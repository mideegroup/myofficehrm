import "reflect-metadata";

import { randomUUID } from "node:crypto";

import type { INestApplicationContext } from "@nestjs/common";
import { Global, HttpException, Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import type { SessionId, TenantId, UserId } from "@myofficehrm/types";

import { AuthRepository } from "../../shared/auth/auth.repository.js";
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
import { EmployeeRowsetRepository } from "../../shared/employee/rowset.repository.js";
import { OrgRepository } from "../../shared/org/org.repository.js";
import { TenantContext } from "../../shared/tenancy/tenant-context.js";
import {
  WorkflowCoreService,
  type WorkflowSubjectBinding,
} from "../../shared/workflows/workflow-core.service.js";
import { WORKFLOW_ERROR_CODES } from "../../shared/workflows/workflow.errors.js";
import { WorkflowAdminService } from "../../shared/workflows/workflow-admin.service.js";
import { WorkflowRepository } from "../../shared/workflows/workflow.repository.js";
import { deleteTenantFixtureRows } from "../../shared/testing/owner-fixture-teardown.js";
import {
  seedActorPrincipalFixtures,
  SYSTEM_PRINCIPAL_ID,
  TEST_ACTOR_PRINCIPAL_ID,
} from "../../shared/testing/principal-fixtures.js";

/**
 * P3-T4's acceptance arc — the approval core (`WorkflowInstance`/
 * `WorkflowTask`, leave.md §7 + `06` §1's one-abstraction rule) proven
 * end-to-end at the shared-core layer, which is where the whole system
 * reaches it (`hrm → platform` is lint-denied; the engine lives in
 * `shared/`):
 *
 *  • THE GENERIC SHAPE — every fixture below is a NON-LEAVE subject
 *    (`specRequest`, a stub registry binding over repo-level employee
 *    rows): mint/decide/cancel/park run identically to the leave
 *    binding T5 registers — the registry carries the vocabulary, the
 *    core carries none.
 *  • §7.2's linear mint — ONE task `sequence=1, kind='approval'`;
 *    assignee resolution: live manager keeps the assignment, a
 *    separated/absent manager parks (NULL assignee, valid pending).
 *  • §7.3's three decide paths — assignee / delegate (audit
 *    `decidedAsDelegateOf`) / scope-covering override (audit
 *    `override: true`); none → `APPROVAL_NOT_ASSIGNED` 403.
 *  • The parked pool is scope-BOUNDED — an override holder outside
 *    the subject's bound neither sees (`listParked`) nor decides
 *    parked work (existence-disclosure posture).
 *  • F-LEAVE-3 — `decision_idempotency_key` replay returns the
 *    recorded outcome; foreign reuse → `APPROVAL_TASK_STATE` 409;
 *    re-decision → 409; reject-without-comment → 422.
 *  • §7.1's derivation — reject → instance `rejected` terminal;
 *    all-approved → `approved`; `completedAt` stamps on terminal;
 *    cancel cascades pending tasks → `cancelled`.
 *  • `workflow.task.decided` + `workflow.instance.cancelled` audit
 *    rows land in the causal tx (each entity's trail is its own —
 *    the subject-row audit is T5's caller-side composition).
 *  • `GET /workflow/instances/:id`'s read gate — `requestedBy` own-
 *    record axis OR a covering `readPermission` scope; anything else
 *    answers 404.
 *
 * DB-gated: BUSINESS_DATABASE_URL + CATALOG_DATABASE_URL, the real
 * Nest DI tree inside TenantContext — RLS is the production path.
 */
const DB =
  !!process.env.BUSINESS_DATABASE_URL &&
  !!process.env.CATALOG_DATABASE_URL &&
  !!process.env.MIGRATION_DATABASE_URL;
const envIt = DB ? it : it.skip;
const TEST_TIMEOUT = 60_000;

const tenantA = randomUUID();
const tenantB = randomUUID();

let app: INestApplicationContext;
let context: TenantContext;
let core: WorkflowCoreService;
let admin: WorkflowAdminService;
let wfRepo: WorkflowRepository;
let repo: EmployeeRepository;
let rowset: EmployeeRowsetRepository;
let orgRepo: OrgRepository;
let authRepo: AuthRepository;

const seededUserIds: { tenantId: string; userId: string }[] = [];
const seededRoleIds: string[] = [];
const seededPermissionIds: string[] = [];

/** THE stub binding — the generic shape proven: a non-leave subject
 *  whose resolvers answer from spec-controlled maps (the same
 *  contract T5's leave binding fulfils against `leave_requests`). */
const SUBJECT_TYPE = "leaveRequest";
const WORKFLOW_TYPE = "leave.request";
const OVERRIDE_KEY = "spec:approve";
const READ_KEY = "spec:read";
const DELEGATION_SCOPE = "leaveApprovals";

/** subjectId → the employees the stub resolvers answer. Populated
 *  per-fixture; resolvers read it live so a delegation minted after
 *  the instance still resolves at decide-time. */
const stubEmployees = new Map<
  string,
  { subjectEmployeeId?: string; assigneeEmployeeId?: string }
>();

const SPEC_BINDING: WorkflowSubjectBinding = {
  subjectType: SUBJECT_TYPE,
  type: WORKFLOW_TYPE,
  overridePermission: OVERRIDE_KEY,
  delegationScope: DELEGATION_SCOPE,
  readPermission: READ_KEY,
  approvalRequired: true,
  deliveries: ["transactional"],
  events: [
    {
      eventType: "leave.requested",
      extractSubjectId: (payload) =>
        typeof payload["requestId"] === "string"
          ? payload["requestId"]
          : undefined,
    },
  ],
  projectConditionFacts: (_tx, subjectId) =>
    Promise.resolve({
      subjectEmployeeId:
        stubEmployees.get(subjectId)?.subjectEmployeeId ?? null,
    }),
  updateTargets: {
    "leave.request.apply-approval": {
      valueSchema: z.null(),
      // Same contract as the live leave binding — the target commits
      // terminal approval state, so its node may only feed `approved`
      // complete terminals.
      terminalOutcome: "approved",
      execute: () => Promise.resolve({ specNoop: true }),
    },
  },
  resolveSubjectEmployeeId: (_tx, subjectId) =>
    Promise.resolve(stubEmployees.get(subjectId)?.subjectEmployeeId),
  resolveAssigneeEmployeeId: (_tx, subjectId) =>
    Promise.resolve(stubEmployees.get(subjectId)?.assigneeEmployeeId),
  resolveSubjectSummary: (_tx, subjectId) =>
    Promise.resolve(
      stubEmployees.has(subjectId) ? { id: subjectId } : undefined,
    ),
};

async function bootContext(): Promise<INestApplicationContext> {
  const [{ SharedModule }, { PlatformModule }] = await Promise.all([
    import("../../shared/shared.module.js"),
    import("../platform.module.js"),
  ]);
  // Global like the prod CryptoModule — TenantDekService resolves only
  // through a global registration (the auth-flows spec's shim, same
  // shape): platform/ can't reach catalog/'s CryptoModule.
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
  @Module({ imports: [SharedModule, PlatformModule, SpecCryptoModule] })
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
    userId?: string;
    grants?: ScopedGrant[];
  } = {},
): AuthPrincipal {
  const permissions = new Set(extra.permissions ?? []);
  return {
    userId: (extra.userId ?? TEST_ACTOR_PRINCIPAL_ID) as UserId,
    accountId: "00000000-0000-4000-8000-00000000acc1",
    tenantSessionId: randomUUID() as SessionId,
    platformSessionId: "00000000-0000-4000-8000-00000000a5e1",
    tenantId: tenantId as TenantId,
    user: {
      email: "workflows-spec@example.invalid",
      displayName: "Workflows Spec",
      status: "active",
      emailVerified: true,
      mfaEnabled: false,
      passwordChangeRequired: false,
    },
    permissions,
    roles: new Set(),
    scope: {
      grants: extra.grants ?? [grant([...permissions])],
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

async function seedDepartment(tenantId: string) {
  return run(tenantId, () =>
    orgRepo.withTx(async (tx) => {
      const entity = await orgRepo.insertLegalEntity(tx, {
        name: `Spec Entity ${num("E")}`,
        code: num("ENT"),
        country: "LK",
        currencyCode: "LKR",
        timezone: "Asia/Colombo",
      });
      return orgRepo.insertDepartment(tx, {
        name: `Spec Dept ${num("D")}`,
        code: num("DEP"),
        legalEntityId: entity.id,
      });
    }),
  );
}

async function seedUser(tenantId: string): Promise<UserRow> {
  const email = `u-${randomUUID()}@spec.invalid`;
  const user = await run(tenantId, () =>
    authRepo.createUser({
      email,
      normalizedEmail: normalizeEmail(email),
      platformUserId: randomUUID(),
      displayName: "Workflows Spec User",
      status: "active",
    }),
  );
  seededUserIds.push({ tenantId, userId: user.id });
  return user;
}

async function seedEmployee(
  tenantId: string,
  extra: {
    userId?: string;
    departmentId?: string;
    status?: "active" | "onLeave" | "suspended" | "separated";
  } = {},
) {
  return run(tenantId, () =>
    repo.withTx((tx) =>
      repo.insertEmployee(tx, {
        firstName: "Spec",
        lastName: `Person-${num("N")}`,
        employeeNumber: num("EMP"),
        userId: extra.userId ?? null,
        departmentId: extra.departmentId ?? null,
        status: extra.status ?? "active",
      }),
    ),
  );
}

/** A real permission + role + bound `user_roles` grant — the override
 *  scope's row-backed binding (the scope-groups spec's seam). */
async function seedBoundGrant(
  tenantId: string,
  user: UserRow,
  key: string,
  bounds: { scopeDepartmentId?: string; scopeLocationId?: string },
): Promise<void> {
  let permission = await run(tenantId, () => authRepo.findPermissionByKey(key));
  if (permission === undefined) {
    permission = await run(tenantId, () => authRepo.createPermission({ key }));
    seededPermissionIds.push(permission.id);
  }
  const role = await run(tenantId, () =>
    authRepo.createRole({ key: `spec-${num("R")}`, name: "Bound Spec" }),
  );
  seededRoleIds.push(role.id);
  await run(tenantId, async () => {
    await authRepo.grantPermissionToRole(role.id, permission.id);
    await authRepo.assignUserRole({
      userId: user.id,
      roleId: role.id,
      scopeType: "scoped",
      ...bounds,
    });
  });
}

/** Every minted instance — the teardown sweeps still-pending rows
 *  (DELETE is revoked from `app_runtime` on both workflow tables —
 *  §14's history posture — so cancel-to-terminal is the only cleanup
 *  the runtime grant can reach; parked NULL-assignee residue would
 *  otherwise sit in the pool on a reused DB). */
const minted: { tenantId: string; instanceId: string }[] = [];

/** The minted pair + a pending-instance guard — the spec's compose. */
async function mint(
  tenantId: string,
  subjectId: string,
  requestedBy?: string,
  createdBy?: string,
) {
  const out = await run(tenantId, () =>
    wfRepo.withTx(async (tx) => {
      await wfRepo.ensureBuiltInWorkflowGraph(tx);
      const triggered = await core.trigger(tx, {
        eventType: "leave.requested",
        delivery: "transactional",
        eventId: randomUUID(),
        payload: { requestId: subjectId },
        type: WORKFLOW_TYPE,
        subjectType: SUBJECT_TYPE,
        requestedBy: requestedBy ?? null,
        createdBy: createdBy ?? null,
      });
      if (triggered.waitTask === undefined) {
        throw new Error("spec workflow minted no approval wait task");
      }
      return { instance: triggered.instance, task: triggered.waitTask };
    }),
  );
  minted.push({ tenantId, instanceId: out.instance.id });
  return out;
}

async function auditLog(tenantId: string) {
  return run(tenantId, () => orgRepo.withTx((tx) => orgRepo.listAuditLogs(tx)));
}

beforeAll(async () => {
  if (!DB) return;
  process.env.AUTH_TOKEN_SECRET ??= "spec-secret-".padEnd(48, "x");
  process.env.KMS_MASTER_KEY ??= "cd".repeat(32);
  app = await bootContext();
  context = app.get(TenantContext);
  core = app.get(WorkflowCoreService);
  admin = app.get(WorkflowAdminService);
  wfRepo = app.get(WorkflowRepository);
  repo = app.get(EmployeeRepository);
  rowset = app.get(EmployeeRowsetRepository);
  orgRepo = app.get(OrgRepository);
  authRepo = app.get(AuthRepository);
  core.registerSubject(SPEC_BINDING);
  for (const tenantId of [tenantA, tenantB]) {
    await run(tenantId, () => seedActorPrincipalFixtures(authRepo));
  }
});

afterAll(async () => {
  if (!DB) return;
  try {
    core.clearSubjects();
    stubEmployees.clear();
    for (const tenantId of [tenantA, tenantB]) {
      await run(tenantId, async () => {
        // §14 revokes DELETE on both workflow tables — the teardown
        // sweep is cancel-to-terminal, gated on `pending`: draining the
        // pending/parked pool is its only job (parked NULL-assignee
        // rows would otherwise sit in the pool on a reused DB).
        // Approved instances sit outside the pool already — cancelling
        // them would only mint withdrawal audit entries; rejected/
        // cancelled are already terminal. Terminal residue is history,
        // like every module's under the append-posture grants.
        const sweeper = actor(tenantId);
        for (const { tenantId: t, instanceId } of minted) {
          if (t !== tenantId) continue;
          await wfRepo.withTx(async (tx) => {
            const inst = await wfRepo.findWorkflowInstanceById(tx, instanceId);
            if (inst === undefined || inst.status !== "pending") return;
            await core.cancel(tx, instanceId, sweeper);
          });
        }
        // Workflow rows cascade on the instance; instances/tasks die
        // with the tenant-scoped purge of their subjects' users —
        // employees RESTRICT nothing here (decided_by/assignee are
        // SET-NULL-style value refs, `06` §1's audit-posture shape).
        await repo.withTx((tx) => repo.purgeEmployeeData(tx));
        await deleteTenantFixtureRows([tenantId]);
        for (const id of seededRoleIds) await authRepo.deleteRole(id);
        for (const id of seededPermissionIds) {
          await authRepo.deletePermission(id);
        }
        await orgRepo.withTx((tx) => orgRepo.purgeOrgData(tx));
      });
    }
  } finally {
    await app.close();
  }
});

// ── §7.2's linear mint + §7.3's assignee resolution ─────────────────

describe("workflow core — mint + assignee resolution (§7.1/§7.2/§7.3)", () => {
  envIt(
    "live manager candidate keeps the assignment; separated/absent candidate parks — ONE task sequence=1 kind='approval' either way",
    { timeout: TEST_TIMEOUT },
    async () => {
      // Assigned path — the resolver's candidate is a live employee.
      const subjectA = randomUUID();
      const assignee = await seedEmployee(tenantA);
      const subjectEmp = await seedEmployee(tenantA);
      stubEmployees.set(subjectA, {
        subjectEmployeeId: subjectEmp.id,
        assigneeEmployeeId: assignee.id,
      });
      const assigned = await mint(tenantA, subjectA);
      expect(assigned.instance.status).toBe("pending");
      expect(assigned.instance.type).toBe(WORKFLOW_TYPE);
      expect(assigned.instance.subjectType).toBe(SUBJECT_TYPE);
      expect(assigned.task.assigneeEmployeeId).toBe(assignee.id);
      expect(assigned.task.sequence).toBe(1);
      expect(assigned.task.kind).toBe("approval");
      expect(assigned.task.status).toBe("pending");
      expect(assigned.instance.createdBy).toBe(SYSTEM_PRINCIPAL_ID);
      expect(assigned.task.createdBy).toBe(SYSTEM_PRINCIPAL_ID);

      // Parked path — a separated candidate is unresolvable (§7.3's
      // live check); an absent candidate parks identically.
      const subjectB = randomUUID();
      const dead = await seedEmployee(tenantA, { status: "separated" });
      stubEmployees.set(subjectB, {
        subjectEmployeeId: subjectEmp.id,
        assigneeEmployeeId: dead.id,
      });
      const parked = await mint(tenantA, subjectB);
      expect(parked.task.status).toBe("pending");
      expect(parked.task.assigneeEmployeeId).toBeNull();

      const subjectC = randomUUID();
      stubEmployees.set(subjectC, { subjectEmployeeId: subjectEmp.id });
      const unparkedNone = await mint(tenantA, subjectC);
      expect(unparkedNone.task.assigneeEmployeeId).toBeNull();
    },
  );

  envIt(
    "the pending-instance partial unique is one-live-process — a raced second mint on the same subject is a domain 409",
    { timeout: TEST_TIMEOUT },
    async () => {
      const subjectId = randomUUID();
      stubEmployees.set(subjectId, {});
      await mint(tenantA, subjectId);
      await expectHttpError(
        mint(tenantA, subjectId),
        409,
        WORKFLOW_ERROR_CODES.WORKFLOW_INSTANCE_PENDING,
      );
      // A second subject on another tenant is an independent process.
      stubEmployees.set(subjectId, {});
      const b = await mint(tenantB, subjectId);
      expect(b.instance.tenantId).toBe(tenantB);
    },
  );
});

// ── §7.3's three decide paths + derivation + audit ──────────────────

describe("workflow core — the three decide paths (§7.3 + §7.1)", () => {
  envIt(
    "assignee approves → task+instance terminal; workflow.task.decided audits on the task row",
    { timeout: TEST_TIMEOUT },
    async () => {
      const subjectId = randomUUID();
      const managerUser = await seedUser(tenantA);
      const assignee = await seedEmployee(tenantA, {
        userId: managerUser.id,
      });
      const subjectEmp = await seedEmployee(tenantA);
      stubEmployees.set(subjectId, {
        subjectEmployeeId: subjectEmp.id,
        assigneeEmployeeId: assignee.id,
      });
      const { task, instance } = await mint(tenantA, subjectId);
      const approver = actor(tenantA, { userId: managerUser.id });

      const out = await run(tenantA, () =>
        wfRepo.withTx((tx) =>
          core.decide(tx, task.id, {
            decision: "approved",
            actor: approver,
          }),
        ),
      );
      expect(out.via).toBe("assignee");
      expect(out.replayed).toBe(false);
      expect(out.task.status).toBe("approved");
      expect(out.task.decidedBy).toBe(managerUser.id);
      expect(out.instance.status).toBe("approved"); // §7.1 all-approved
      expect(out.instance.completedAt).not.toBeNull();

      const logs = await auditLog(tenantA);
      const row = logs.find(
        (r) => r.action === "workflow.task.decided" && r.entityId === task.id,
      );
      expect(row).toBeDefined();
      expect(JSON.stringify(row?.newValues)).toContain(`"decision":"approved"`);
      expect(JSON.stringify(row?.newValues)).not.toContain(
        "decidedAsDelegateOf",
      );
      expect(instance.id).toBe(out.instance.id);
    },
  );

  envIt(
    "a covering delegate acts-as — decidedBy is the REAL user, decidedAsDelegateOf carries the assignee",
    { timeout: TEST_TIMEOUT },
    async () => {
      const subjectId = randomUUID();
      const managerUser = await seedUser(tenantA);
      const delegateUser = await seedUser(tenantA);
      const assignee = await seedEmployee(tenantA, {
        userId: managerUser.id,
      });
      const delegate = await seedEmployee(tenantA, {
        userId: delegateUser.id,
      });
      const subjectEmp = await seedEmployee(tenantA);
      stubEmployees.set(subjectId, {
        subjectEmployeeId: subjectEmp.id,
        assigneeEmployeeId: assignee.id,
      });
      const { task } = await mint(tenantA, subjectId);

      // Delegation minted AFTER the instance — decide-time resolution
      // covers it (§7.3: never a mint-time retarget).
      const today = new Date().toISOString().slice(0, 10);
      await run(tenantA, () =>
        rowset.withTx((tx) =>
          rowset.insertDelegation(tx, {
            delegatorId: assignee.id,
            delegateId: delegate.id,
            scope: DELEGATION_SCOPE,
            fromDate: today,
            toDate: "2099-12-31",
            actorId: managerUser.id,
          }),
        ),
      );

      const out = await run(tenantA, () =>
        wfRepo.withTx((tx) =>
          core.decide(tx, task.id, {
            decision: "approved",
            actor: actor(tenantA, { userId: delegateUser.id }),
          }),
        ),
      );
      expect(out.via).toBe("delegate");
      expect(out.task.decidedBy).toBe(delegateUser.id); // the REAL user
      const logs = await auditLog(tenantA);
      const row = logs.find(
        (r) => r.action === "workflow.task.decided" && r.entityId === task.id,
      );
      expect(JSON.stringify(row?.newValues)).toContain(
        `"decidedAsDelegateOf":"${assignee.id}"`,
      );
    },
  );

  envIt(
    "a scope-covering override decides a task it is not assigned to — override: true in audit",
    { timeout: TEST_TIMEOUT },
    async () => {
      const subjectId = randomUUID();
      const dept = await seedDepartment(tenantA);
      const subjectEmp = await seedEmployee(tenantA, {
        departmentId: dept.id,
      });
      const assignee = await seedEmployee(tenantA);
      stubEmployees.set(subjectId, {
        subjectEmployeeId: subjectEmp.id,
        assigneeEmployeeId: assignee.id,
      });
      const { task } = await mint(tenantA, subjectId);

      const approverUser = await seedUser(tenantA);
      await seedBoundGrant(tenantA, approverUser, OVERRIDE_KEY, {
        scopeDepartmentId: dept.id,
      });
      const bound = actor(tenantA, {
        userId: approverUser.id,
        grants: [grant([OVERRIDE_KEY], { scopeDepartmentId: dept.id })],
      });
      const out = await run(tenantA, () =>
        wfRepo.withTx((tx) =>
          core.decide(tx, task.id, {
            decision: "approved",
            actor: bound,
          }),
        ),
      );
      expect(out.via).toBe("override");
      expect(out.task.decidedBy).toBe(approverUser.id);
      const logs = await auditLog(tenantA);
      const row = logs.find(
        (r) => r.action === "workflow.task.decided" && r.entityId === task.id,
      );
      expect(JSON.stringify(row?.newValues)).toContain(`"override":true`);
    },
  );

  envIt(
    "no path → APPROVAL_NOT_ASSIGNED 403: a stranger (not assignee, not delegate, no covering override) cannot decide",
    { timeout: TEST_TIMEOUT },
    async () => {
      const subjectId = randomUUID();
      const assignee = await seedEmployee(tenantA);
      const subjectEmp = await seedEmployee(tenantA);
      stubEmployees.set(subjectId, {
        subjectEmployeeId: subjectEmp.id,
        assigneeEmployeeId: assignee.id,
      });
      const { task } = await mint(tenantA, subjectId);
      const stranger = await seedUser(tenantA);
      await expectHttpError(
        run(tenantA, () =>
          wfRepo.withTx((tx) =>
            core.decide(tx, task.id, {
              decision: "approved",
              actor: actor(tenantA, { userId: stranger.id }),
            }),
          ),
        ),
        403,
        WORKFLOW_ERROR_CODES.APPROVAL_NOT_ASSIGNED,
      );
      // The task is untouched — still pending, undecided.
      const reread = await run(tenantA, () =>
        wfRepo.withTx((tx) => wfRepo.findWorkflowTaskById(tx, task.id)),
      );
      expect(reread?.status).toBe("pending");
      expect(reread?.decidedBy).toBeNull();
    },
  );
});

// ── §7.3's parked pool — scope-BOUNDED, never unfiltered ────────────

describe("workflow core — the parked pool is scope-BOUNDED (§7.3)", () => {
  envIt(
    "a parked task decides ONLY via a scope-covering override; an unbounded-by-scope holder gets APPROVAL_NOT_ASSIGNED and sees nothing in listParked",
    { timeout: TEST_TIMEOUT },
    async () => {
      const deptA = await seedDepartment(tenantA);
      const deptB = await seedDepartment(tenantA);
      const subjectEmp = await seedEmployee(tenantA, {
        departmentId: deptA.id,
      });
      const subjectId = randomUUID();
      stubEmployees.set(subjectId, { subjectEmployeeId: subjectEmp.id });
      const { task } = await mint(tenantA, subjectId); // no assignee → parked
      expect(task.assigneeEmployeeId).toBeNull();

      // An override holder bound to dept B — the SAME permission, the
      // WRONG bound — neither sees nor decides the dept-A parked work.
      const outsideUser = await seedUser(tenantA);
      const outside = actor(tenantA, {
        userId: outsideUser.id,
        grants: [grant([OVERRIDE_KEY], { scopeDepartmentId: deptB.id })],
      });
      await expectHttpError(
        run(tenantA, () =>
          wfRepo.withTx((tx) =>
            core.decide(tx, task.id, {
              decision: "approved",
              actor: outside,
            }),
          ),
        ),
        403,
        WORKFLOW_ERROR_CODES.APPROVAL_NOT_ASSIGNED,
      );
      const outsidePool = await run(tenantA, () =>
        wfRepo.withTx((tx) => core.listParked(tx, outside)),
      );
      expect(outsidePool.some((p) => p.task.id === task.id)).toBe(false);

      // The covering holder sees + decides.
      const coveringUser = await seedUser(tenantA);
      const covering = actor(tenantA, {
        userId: coveringUser.id,
        grants: [grant([OVERRIDE_KEY], { scopeDepartmentId: deptA.id })],
      });
      const insidePool = await run(tenantA, () =>
        wfRepo.withTx((tx) => core.listParked(tx, covering)),
      );
      const hit = insidePool.find((p) => p.task.id === task.id);
      expect(hit).toBeDefined();
      expect(hit?.subjectEmployeeId).toBe(subjectEmp.id);

      const out = await run(tenantA, () =>
        wfRepo.withTx((tx) =>
          core.decide(tx, task.id, {
            decision: "approved",
            actor: covering,
          }),
        ),
      );
      expect(out.via).toBe("override");
      expect(out.instance.status).toBe("approved");
    },
  );
});

// ── F-LEAVE-3 idempotency + the 422/409 posture ─────────────────────

describe("workflow core — decision idempotency + state posture (F-LEAVE-3)", () => {
  envIt(
    "replay with the same key+decision returns the recorded outcome un-written; foreign reuse and re-decision 409",
    { timeout: TEST_TIMEOUT },
    async () => {
      const subjectId = randomUUID();
      const managerUser = await seedUser(tenantA);
      const assignee = await seedEmployee(tenantA, {
        userId: managerUser.id,
      });
      const subjectEmp = await seedEmployee(tenantA);
      stubEmployees.set(subjectId, {
        subjectEmployeeId: subjectEmp.id,
        assigneeEmployeeId: assignee.id,
      });
      const { task } = await mint(tenantA, subjectId);
      const key = `dec-${randomUUID()}`;
      const approver = actor(tenantA, { userId: managerUser.id });

      const first = await run(tenantA, () =>
        wfRepo.withTx((tx) =>
          core.decide(tx, task.id, {
            decision: "approved",
            idempotencyKey: key,
            actor: approver,
          }),
        ),
      );
      expect(first.task.decisionIdempotencyKey).toBe(key);
      const firstDecidedAt = first.task.decidedAt;

      // Replay — same task, same decision, same key → the recorded
      // outcome, no re-write (decidedAt is the store's own stamp).
      const replay = await run(tenantA, () =>
        wfRepo.withTx((tx) =>
          core.decide(tx, task.id, {
            decision: "approved",
            idempotencyKey: key,
            actor: approver,
          }),
        ),
      );
      expect(replay.replayed).toBe(true);
      expect(replay.task.decidedAt?.getTime()).toBe(firstDecidedAt?.getTime());

      // The replay wrote NOTHING — one `workflow.task.decided` audit
      // row total (the original decide's); a second would mean the
      // replay re-fired the decision write.
      const decideAudits = await auditLog(tenantA);
      expect(
        decideAudits.filter(
          (r) => r.action === "workflow.task.decided" && r.entityId === task.id,
        ),
      ).toHaveLength(1);

      // Same key, DIFFERENT decision — foreign shape → 409.
      await expectHttpError(
        run(tenantA, () =>
          wfRepo.withTx((tx) =>
            core.decide(tx, task.id, {
              decision: "rejected",
              comment: "nope",
              idempotencyKey: key,
              actor: approver,
            }),
          ),
        ),
        409,
        WORKFLOW_ERROR_CODES.APPROVAL_TASK_STATE,
      );

      // The same key on ANOTHER task — foreign reuse → 409.
      const subject2 = randomUUID();
      stubEmployees.set(subject2, {
        subjectEmployeeId: subjectEmp.id,
        assigneeEmployeeId: assignee.id,
      });
      const { task: task2 } = await mint(tenantA, subject2);
      await expectHttpError(
        run(tenantA, () =>
          wfRepo.withTx((tx) =>
            core.decide(tx, task2.id, {
              decision: "approved",
              idempotencyKey: key,
              actor: approver,
            }),
          ),
        ),
        409,
        WORKFLOW_ERROR_CODES.APPROVAL_TASK_STATE,
      );

      // Re-decision — a decided task is immutable history → 409.
      await expectHttpError(
        run(tenantA, () =>
          wfRepo.withTx((tx) =>
            core.decide(tx, task.id, {
              decision: "rejected",
              comment: "again",
              actor: approver,
            }),
          ),
        ),
        409,
        WORKFLOW_ERROR_CODES.APPROVAL_TASK_STATE,
      );
    },
  );

  envIt(
    "reject requires comment — 422 VALIDATION_FAILED without; with comment it lands terminal",
    { timeout: TEST_TIMEOUT },
    async () => {
      const subjectId = randomUUID();
      const managerUser = await seedUser(tenantA);
      const assignee = await seedEmployee(tenantA, {
        userId: managerUser.id,
      });
      stubEmployees.set(subjectId, { assigneeEmployeeId: assignee.id });
      const { task } = await mint(tenantA, subjectId);
      const approver = actor(tenantA, { userId: managerUser.id });

      await expectHttpError(
        run(tenantA, () =>
          wfRepo.withTx((tx) =>
            core.decide(tx, task.id, {
              decision: "rejected",
              actor: approver,
            }),
          ),
        ),
        422,
        "VALIDATION_FAILED",
      );

      const out = await run(tenantA, () =>
        wfRepo.withTx((tx) =>
          core.decide(tx, task.id, {
            decision: "rejected",
            comment: "Insufficient justification",
            actor: approver,
          }),
        ),
      );
      expect(out.task.status).toBe("rejected");
      expect(out.task.comment).toBe("Insufficient justification");
      expect(out.instance.status).toBe("rejected"); // §7.1 terminal
      expect(out.instance.completedAt).not.toBeNull();
    },
  );
});

// ── cancel cascade + the inspection gate ────────────────────────────

describe("workflow core — cancel cascade + the §10.1 inspection gate", () => {
  envIt(
    "cancel → instance cancelled + pending tasks cancelled + audit; terminal instances are immutable",
    { timeout: TEST_TIMEOUT },
    async () => {
      const subjectId = randomUUID();
      stubEmployees.set(subjectId, {});
      const { instance, task } = await mint(tenantA, subjectId);
      const canceller = await seedUser(tenantA);
      const a = actor(tenantA, { userId: canceller.id });

      const out = await run(tenantA, () =>
        wfRepo.withTx((tx) => core.cancel(tx, instance.id, a)),
      );
      expect(out.instance.status).toBe("cancelled");
      expect(out.instance.completedAt).not.toBeNull();
      expect(out.cancelledTasks.map((t) => t.id)).toContain(task.id);
      const reread = await run(tenantA, () =>
        wfRepo.withTx((tx) => wfRepo.findWorkflowTaskById(tx, task.id)),
      );
      expect(reread?.status).toBe("cancelled");

      const logs = await auditLog(tenantA);
      const row = logs.find(
        (r) =>
          r.action === "workflow.instance.cancelled" &&
          r.entityId === instance.id,
      );
      expect(row).toBeDefined();

      // Terminal — a second cancel 409s; a decide on the cancelled
      // task 409s (immutable history).
      await expectHttpError(
        run(tenantA, () =>
          wfRepo.withTx((tx) => core.cancel(tx, instance.id, a)),
        ),
        409,
        WORKFLOW_ERROR_CODES.WORKFLOW_INSTANCE_STATE,
      );
      await expectHttpError(
        run(tenantA, () =>
          wfRepo.withTx((tx) =>
            core.decide(tx, task.id, { decision: "approved", actor: a }),
          ),
        ),
        409,
        WORKFLOW_ERROR_CODES.APPROVAL_TASK_STATE,
      );
    },
  );

  envIt(
    "§8.1's approved → cancelled withdrawal — the decided task keeps its record; rejected instances are immutable",
    { timeout: TEST_TIMEOUT },
    async () => {
      const subjectId = randomUUID();
      const managerUser = await seedUser(tenantA);
      const assignee = await seedEmployee(tenantA, {
        userId: managerUser.id,
      });
      stubEmployees.set(subjectId, { assigneeEmployeeId: assignee.id });
      const { instance, task } = await mint(tenantA, subjectId);
      const approver = actor(tenantA, { userId: managerUser.id });
      const key = `dec-${randomUUID()}`;
      await run(tenantA, () =>
        wfRepo.withTx((tx) =>
          core.decide(tx, task.id, {
            decision: "approved",
            idempotencyKey: key,
            actor: approver,
          }),
        ),
      );

      // Withdrawal — the §8.1 approved→cancelled row: instance cancels,
      // the DECIDED task keeps its record (only pending tasks cascade).
      const canceller = await seedUser(tenantA);
      const out = await run(tenantA, () =>
        wfRepo.withTx((tx) =>
          core.cancel(
            tx,
            instance.id,
            actor(tenantA, { userId: canceller.id }),
          ),
        ),
      );
      expect(out.instance.status).toBe("cancelled");
      expect(out.instance.completedAt).not.toBeNull();
      expect(out.cancelledTasks).toHaveLength(0);
      const reread = await run(tenantA, () =>
        wfRepo.withTx((tx) => wfRepo.findWorkflowTaskById(tx, task.id)),
      );
      expect(reread?.status).toBe("approved"); // decision is history
      const logs = await auditLog(tenantA);
      const row = logs.find(
        (r) =>
          r.action === "workflow.instance.cancelled" &&
          r.entityId === instance.id,
      );
      expect(JSON.stringify(row?.newValues)).toContain(
        `"previousStatus":"approved"`,
      );

      // Replay AFTER withdrawal — the honest pair: the task carries the
      // RECORDED decision (`approved`, immutable history); the instance
      // carries LIVE state (`cancelled`). `replayed` = the no-write
      // signal — a replayed decide never re-emits the domain event.
      const replay = await run(tenantA, () =>
        wfRepo.withTx((tx) =>
          core.decide(tx, task.id, {
            decision: "approved",
            idempotencyKey: key,
            actor: approver,
          }),
        ),
      );
      expect(replay.replayed).toBe(true);
      expect(replay.task.status).toBe("approved");
      expect(replay.instance.status).toBe("cancelled");

      // …and the replay wrote NOTHING — exactly one `workflow.task.
      // decided` row exists for the task (the store check is read-only;
      // a second decide audit would mean the replay re-fired).
      const after = await auditLog(tenantA);
      expect(
        after.filter(
          (r) => r.action === "workflow.task.decided" && r.entityId === task.id,
        ),
      ).toHaveLength(1);

      // Rejected is immutable — no withdrawal from a terminal reject.
      const subjectId2 = randomUUID();
      stubEmployees.set(subjectId2, { assigneeEmployeeId: assignee.id });
      const rejected = await mint(tenantA, subjectId2);
      await run(tenantA, () =>
        wfRepo.withTx((tx) =>
          core.decide(tx, rejected.task.id, {
            decision: "rejected",
            comment: "no",
            actor: approver,
          }),
        ),
      );
      await expectHttpError(
        run(tenantA, () =>
          wfRepo.withTx((tx) =>
            core.cancel(tx, rejected.instance.id, approver),
          ),
        ),
        409,
        WORKFLOW_ERROR_CODES.WORKFLOW_INSTANCE_STATE,
      );
    },
  );

  envIt(
    "GET /workflow/instances/:id's read gate — requestedBy own-record axis OR covering read scope; else 404",
    { timeout: TEST_TIMEOUT },
    async () => {
      const dept = await seedDepartment(tenantA);
      const subjectEmp = await seedEmployee(tenantA, {
        departmentId: dept.id,
      });
      const requester = await seedUser(tenantA);
      const filer = await seedUser(tenantA);
      const subjectId = randomUUID();
      stubEmployees.set(subjectId, { subjectEmployeeId: subjectEmp.id });
      const { instance, task } = await mint(
        tenantA,
        subjectId,
        requester.id,
        filer.id,
      );
      // The filer seam — `createdBy` names the acting admin, never the
      // requester (T5's admin-filed path).
      expect(instance.createdBy).toBe(filer.id);
      expect(task.createdBy).toBe(filer.id);

      // requestedBy = the caller — the own-record axis reads it.
      const self = actor(tenantA, { userId: requester.id });
      const own = await run(tenantA, () => core.getInstance(self, instance.id));
      expect(own.instance.id).toBe(instance.id);
      expect(own.tasks.map((t) => t.id)).toEqual([task.id]);

      // A covering read-scope holder — `spec:read` bound to the
      // subject's department — reads it too.
      const readerUser = await seedUser(tenantA);
      const reader = actor(tenantA, {
        userId: readerUser.id,
        grants: [grant([READ_KEY], { scopeDepartmentId: dept.id })],
      });
      const covered = await run(tenantA, () =>
        core.getInstance(reader, instance.id),
      );
      expect(covered.instance.id).toBe(instance.id);

      // Everyone else answers 404 — the anti-leak posture.
      const stranger = await seedUser(tenantA);
      await expectHttpError(
        run(tenantA, () =>
          core.getInstance(
            actor(tenantA, { userId: stranger.id }),
            instance.id,
          ),
        ),
        404,
        WORKFLOW_ERROR_CODES.NOT_FOUND,
      );
    },
  );
});

// ── Publication gate — a terminal-committing update may only feed its own
//    outcome (Devin review r3: update-field → reject stranded approval
//    side-effects on a rejected request) ─────────────────────────────────

describe("workflow administration — terminal-committing update targets", () => {
  const graph = (applyToKey: string) => ({
    definition: {
      name: "Spec update-target gate",
      type: "leave.request",
      subjectType: "leaveRequest",
    },
    nodes: [
      {
        key: "requested",
        type: "trigger",
        config: { eventType: "leave.requested", delivery: "transactional" },
      },
      {
        key: "manager-approval",
        type: "approval",
        config: { assignee: { type: "subject-manager" } },
      },
      {
        key: "apply",
        type: "update-field",
        config: { target: "leave.request.apply-approval", value: null },
      },
      { key: "done", type: "complete", config: { outcome: "approved" } },
      { key: "rejected", type: "reject", config: { reason: "spec" } },
    ],
    transitions: [
      { fromKey: "requested", toKey: "manager-approval", outcome: "always" },
      { fromKey: "manager-approval", toKey: "apply", outcome: "approved" },
      { fromKey: "manager-approval", toKey: "rejected", outcome: "rejected" },
      { fromKey: "apply", toKey: applyToKey, outcome: "always" },
    ],
  });

  envIt(
    "validate + create refuse a graph routing the approval application to a reject terminal or a later human wait",
    { timeout: TEST_TIMEOUT },
    async () => {
      // The publication gate's own surface — `validate` names the issue.
      const routedReject = await run(tenantA, () =>
        admin.validate({ content: graph("rejected") }),
      );
      expect(routedReject.valid).toBe(false);
      expect(routedReject.issues.map((entry) => entry.code)).toContain(
        "update-target-terminal-outcome",
      );

      // A human wait after the commit is the same contradiction — the
      // decision could still be contradicted downstream.
      const waiting = await run(tenantA, () =>
        admin.validate({
          content: {
            ...graph("done"),
            nodes: [
              ...graph("done").nodes,
              {
                key: "second-approval",
                type: "approval",
                config: { assignee: { type: "subject-manager" } },
              },
            ],
            transitions: [
              ...graph("done").transitions.filter(
                (edge) => edge.fromKey !== "apply",
              ),
              { fromKey: "apply", toKey: "second-approval", outcome: "always" },
              {
                fromKey: "second-approval",
                toKey: "done",
                outcome: "approved",
              },
              {
                fromKey: "second-approval",
                toKey: "rejected",
                outcome: "rejected",
              },
            ],
          },
        }),
      );
      expect(waiting.valid).toBe(false);
      const waitCodes = waiting.issues.map((entry) => entry.code);
      expect(waitCodes).toContain("update-target-downstream-wait");
      expect(waitCodes).toContain("update-target-terminal-outcome");

      // The create path throws the canon validation envelope.
      await expectHttpError(
        run(tenantA, () =>
          admin.create(
            {
              key: `spec-${randomUUID().slice(0, 8)}`,
              content: graph("rejected"),
            },
            actor(tenantA, { permissions: ["workflow:write"] }),
            {},
          ),
        ),
        422,
        "VALIDATION_FAILED",
      );

      // Positive control — update → notification → approved terminal is the
      // built-in's own shape and stays publishable.
      const notification = {
        key: "notice",
        type: "notification",
        config: {
          templateKey: "leave.approved",
          recipients: [{ type: "requester" }],
        },
      };
      const valid = await run(tenantA, () =>
        admin.validate({
          content: {
            ...graph("done"),
            nodes: [...graph("done").nodes, notification],
            transitions: [
              ...graph("done").transitions.filter(
                (edge) => edge.fromKey !== "apply",
              ),
              { fromKey: "apply", toKey: "notice", outcome: "always" },
              { fromKey: "notice", toKey: "done", outcome: "always" },
            ],
          },
        }),
      );
      expect(valid).toEqual({ valid: true, issues: [] });
    },
  );
});

describe("workflow administration — publish concurrency", () => {
  const publishableContent = () => ({
    definition: {
      name: "Spec publish concurrency",
      type: "leave.request",
      subjectType: "leaveRequest",
    },
    nodes: [
      {
        key: "requested",
        type: "trigger",
        config: { eventType: "leave.requested", delivery: "transactional" },
      },
      {
        key: "manager-approval",
        type: "approval",
        config: { assignee: { type: "subject-manager" } },
      },
      {
        key: "apply",
        type: "update-field",
        config: { target: "leave.request.apply-approval", value: null },
      },
      {
        key: "notice",
        type: "notification",
        config: {
          templateKey: "leave.approved",
          recipients: [{ type: "requester" }],
        },
      },
      { key: "done", type: "complete", config: { outcome: "approved" } },
      { key: "rejected", type: "reject", config: { reason: "spec rejection" } },
    ],
    transitions: [
      { fromKey: "requested", toKey: "manager-approval", outcome: "always" },
      { fromKey: "manager-approval", toKey: "apply", outcome: "approved" },
      { fromKey: "manager-approval", toKey: "rejected", outcome: "rejected" },
      { fromKey: "apply", toKey: "notice", outcome: "always" },
      { fromKey: "notice", toKey: "done", outcome: "always" },
    ],
  });

  envIt(
    "concurrent double-publish on the same workflow draft yields exactly one WORKFLOW_PUBLISH_CONFLICT and one published row",
    { timeout: TEST_TIMEOUT },
    async () => {
      const raceTenant = randomUUID();
      await run(raceTenant, () => seedActorPrincipalFixtures(authRepo));
      const acting = actor(raceTenant, {
        permissions: ["workflow:write", "workflow:publish"],
      });
      const created = await run(raceTenant, () =>
        admin.create(
          {
            key: `wf-${randomUUID().slice(0, 8)}`,
            content: publishableContent(),
          },
          acting,
          {},
        ),
      );
      const id = created.definition.id;
      const results = await Promise.allSettled([
        run(raceTenant, () => admin.publish(id, acting, {})),
        run(raceTenant, () => admin.publish(id, acting, {})),
      ]);
      expect(
        results.filter((result) => result.status === "fulfilled"),
      ).toHaveLength(1);
      const rejection = results.find(
        (result) => result.status === "rejected",
      ) as PromiseRejectedResult | undefined;
      expect(rejection).toBeDefined();
      expect(errorCode(rejection?.reason)).toBe("WORKFLOW_PUBLISH_CONFLICT");
      const after = await run(raceTenant, () => admin.get(id, acting));
      expect(
        after.versions.filter((version) => version.status === "published"),
      ).toHaveLength(1);
    },
  );
});
