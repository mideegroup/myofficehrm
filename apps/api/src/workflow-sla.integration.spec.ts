import "reflect-metadata";

import { randomUUID } from "node:crypto";

import type { INestApplicationContext } from "@nestjs/common";
import { Global, Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { NestFactory } from "@nestjs/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  connectErasure,
  ensureBuiltInWorkflowGraph,
  insertWorkflowDefinition,
  insertWorkflowNode,
  insertWorkflowTransition,
  insertWorkflowVersion,
  insertReportDefinition,
  insertReportExecution,
  sql,
  updateWorkflowNodeConfig,
  updateWorkflowVersion,
  updateWorkflowTaskCreatedAt,
  updateWorkflowTaskSlaSchedule,
} from "@myofficehrm/db-business";
import type { SessionId, TenantId, UserId } from "@myofficehrm/types";

import { AuthRepository } from "./shared/auth/auth.repository.js";
import type { AuthPrincipal, ScopedGrant } from "./shared/auth/principal.js";
import { normalizeEmail } from "./shared/auth/password-policy.js";
import type { UserRow } from "./shared/auth/rows.js";
import { ConsistencyRepository } from "./shared/consistency/consistency.repository.js";
import {
  EnvKmsProvider,
  parseKmsMasterKey,
} from "./shared/crypto/env-kms.provider.js";
import { TenantDekService } from "./shared/crypto/tenant-dek.service.js";
import { InMemoryTenantKeyStore } from "./shared/crypto/tenant-key-store.js";
import type { BusinessTx } from "./shared/db/tenant-executor.js";
import { EmployeeRepository } from "./shared/employee/employee.repository.js";
import { EmployeeRowsetRepository } from "./shared/employee/rowset.repository.js";
import { NotificationRepository } from "./shared/notifications/notification.repository.js";
import { OrgRepository } from "./shared/org/org.repository.js";
import { OutboxService } from "./shared/outbox/outbox.service.js";
import { JobRepository } from "./shared/jobs/job.repository.js";
import { LeaveRepository } from "./shared/leave/leave.repository.js";
import { JobRunnerService } from "./shared/jobs/job-runner.service.js";
import { specTenantDirectory } from "./shared/jobs/spec-tenant-directory.js";
import { TenantContext } from "./shared/tenancy/tenant-context.js";
import {
  seedActorPrincipalFixtures,
  TEST_ACTOR_PRINCIPAL_ID,
} from "./shared/testing/principal-fixtures.js";
import { WebhookRepository } from "./shared/webhooks/webhook.repository.js";
import { WebhookService } from "./shared/webhooks/webhook.service.js";
import { WorkflowAdminService } from "./shared/workflows/workflow-admin.service.js";
import {
  WorkflowCoreService,
  type WorkflowSubjectBinding,
} from "./shared/workflows/workflow-core.service.js";
import { WorkflowRepository } from "./shared/workflows/workflow.repository.js";
import { ConsistencyService } from "./hrm/consistency/consistency.service.js";
import { JobConsumersService } from "./hrm/jobs/job-consumers.service.js";

/**
 * P5-T4 — workflow-reporting §8.3/§8.4/§8.5's SLA sweep contract, proven
 * on a deterministic clock by passing `now` explicitly to the core seam.
 * The fixtures use a NON-leave registry stub like the workflow-core spec,
 * but the pinned graph is real row-backed configuration: first approval
 * (SLA 1h) → second approval on `approved`, plus the bounded three-node
 * timeout branch `timeout → notification → escalate`.
 *
 * DB-gated: BUSINESS_DATABASE_URL + CATALOG_DATABASE_URL on a migrated
 * local database. The suite is deliberately explicit-run only in the
 * repo's normal posture because it proves DB state, RLS, audit and the
 * outbox together.
 */
const DB =
  !!process.env.BUSINESS_DATABASE_URL &&
  !!process.env.CATALOG_DATABASE_URL &&
  !!process.env.MIGRATION_DATABASE_URL;
const envIt = DB ? it : it.skip;
const TEST_TIMEOUT = 90_000;
const jobTenant = randomUUID();
function directoryRecord(tenantId: string) {
  return {
    id: tenantId as TenantId,
    slug: `spec-workflow-sla-${tenantId.slice(0, 8)}`,
    name: "Spec Workflow SLA",
    status: "active",
    isolationTier: "shared",
    dbClusterKey: "default",
  };
}
// Read live by the directory double — most workflow fixtures mint a
// per-test tenant id, so `run` registers that row before first use.
const directoryTenants = [directoryRecord(jobTenant)];
const directoryModule = specTenantDirectory(directoryTenants);

let app: INestApplicationContext;
let context: TenantContext;
let admin: WorkflowAdminService;
let core: WorkflowCoreService;
let wfRepo: WorkflowRepository;
let employees: EmployeeRepository;
let rowset: EmployeeRowsetRepository;
let orgRepo: OrgRepository;
let authRepo: AuthRepository;
let outbox: OutboxService;
let notificationRepo: NotificationRepository;
let consistency: ConsistencyService;
let consistencyRepo: ConsistencyRepository;
let runner: JobRunnerService;
let jobRepo: JobRepository;
let leaveRepo: LeaveRepository;
let webhooks: WebhookService;
let webhookRepo: WebhookRepository;
let configService: ConfigService;
let owner: Awaited<ReturnType<typeof connectErasure>> | undefined;

const SUBJECT_TYPE = "leaveRequest";
const WORKFLOW_TYPE = "leave.request";
const OVERRIDE_KEY = "spec:approve";
const READ_KEY = "spec:read";
const DELEGATION_SCOPE = "leaveApprovals";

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
  const [{ SharedModule }, { PlatformModule }, { HrmModule }] =
    await Promise.all([
      import("./shared/shared.module.js"),
      import("./platform/platform.module.js"),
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
    imports: [
      SharedModule,
      PlatformModule,
      HrmModule,
      SpecCryptoModule,
      directoryModule,
    ],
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
  if (
    !directoryTenants.some((tenant) => tenant.id === (tenantId as TenantId))
  ) {
    directoryTenants.push(directoryRecord(tenantId));
  }
  return context.run({ tenantId: tenantId as TenantId, source: "job" }, fn);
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
  extra: { permissions?: string[]; userId?: string } = {},
): AuthPrincipal {
  const permissions = new Set(extra.permissions ?? []);
  return {
    userId: (extra.userId ?? TEST_ACTOR_PRINCIPAL_ID) as UserId,
    accountId: "00000000-0000-4000-8000-00000000acc1",
    tenantSessionId: randomUUID() as SessionId,
    platformSessionId: "00000000-0000-4000-8000-00000000a5e1",
    tenantId: tenantId as TenantId,
    user: {
      email: "workflow-sla-spec@example.invalid",
      displayName: "Workflow SLA Spec",
      status: "active",
      emailVerified: true,
      mfaEnabled: false,
      passwordChangeRequired: false,
    },
    permissions,
    roles: new Set(),
    scope: { grants: [grant([...permissions])] },
  };
}

const num = (prefix: string) =>
  `${prefix}-${randomUUID().slice(0, 8)}`.toUpperCase();

async function seedUser(tenantId: string): Promise<UserRow> {
  const email = `sla-${randomUUID()}@spec.invalid`;
  return run(tenantId, () =>
    authRepo.createUser({
      email,
      normalizedEmail: normalizeEmail(email),
      platformUserId: randomUUID(),
      displayName: "Workflow SLA Spec User",
      status: "active",
    }),
  );
}

async function seedEmployee(
  tenantId: string,
  extra: { userId?: string; status?: "active" | "separated" } = {},
) {
  return run(tenantId, () =>
    employees.withTx((tx) =>
      employees.insertEmployee(tx, {
        firstName: "Sla",
        lastName: `Person-${num("N")}`,
        employeeNumber: num("EMP"),
        userId: extra.userId ?? null,
        status: extra.status ?? "active",
      }),
    ),
  );
}

async function insertSlaGraph(
  tx: BusinessTx,
  tenantId: string,
  nextApproverId: string,
  target: "next-approver" | "delegation" = "next-approver",
  includeTimeoutBranch = true,
): Promise<void> {
  const definition = await insertWorkflowDefinition(tx, tenantId, {
    key: "sla-spec",
    name: "SLA spec workflow",
    description: "Deterministic P5-T4 fixture graph.",
    type: WORKFLOW_TYPE,
    subjectType: SUBJECT_TYPE,
    createdBy: null,
  });
  const version = await insertWorkflowVersion(tx, tenantId, {
    workflowDefinitionId: definition.id,
    version: 1,
    schemaVersion: 1,
    status: "published",
    publishedAt: new Date(),
    publishedBy: null,
    createdBy: null,
  });
  const nodeDefs = [
    {
      key: "start",
      type: "trigger",
      config: { eventType: "leave.requested", delivery: "transactional" },
    },
    {
      key: "first-approval",
      type: "approval",
      config: {
        assignee: { type: "subject-manager" },
        sla: { afterHours: 1 },
      },
    },
    {
      key: "second-approval",
      type: "approval",
      config: { assignee: { type: "employee", employeeId: nextApproverId } },
    },
    {
      key: "apply-approval",
      type: "update-field",
      config: { target: "leave.request.apply-approval", value: null },
    },
    {
      key: "notify-approved",
      type: "notification",
      config: {
        templateKey: "leave.approved",
        recipients: [{ type: "requester" }],
      },
    },
    { key: "approved", type: "complete", config: { outcome: "approved" } },
    {
      key: "notify-rejected",
      type: "notification",
      config: {
        templateKey: "leave.rejected",
        recipients: [{ type: "requester" }],
      },
    },
    { key: "rejected", type: "reject", config: { reason: "spec rejection" } },
    ...(includeTimeoutBranch
      ? [
          { key: "timeout-stamp", type: "timeout", config: {} },
          {
            key: "timeout-notify",
            type: "notification",
            config: {
              templateKey: "workflow.task.timed-out",
              recipients: [{ type: "assignee" }, { type: "delegates" }],
            },
          },
          { key: "escalate-sla", type: "escalate", config: { target } },
        ]
      : []),
  ];
  const ids = new Map<string, string>();
  for (const node of nodeDefs) {
    const row = await insertWorkflowNode(tx, tenantId, {
      workflowVersionId: version.id,
      key: node.key,
      type: node.type,
      config: node.config,
      schemaVersion: 1,
      createdBy: null,
    });
    ids.set(node.key, row.id);
  }
  const edges = [
    ["start", "first-approval", "always"],
    ["first-approval", "second-approval", "approved"],
    ["second-approval", "apply-approval", "approved"],
    ["apply-approval", "notify-approved", "always"],
    ["notify-approved", "approved", "always"],
    ["first-approval", "notify-rejected", "rejected"],
    ["second-approval", "notify-rejected", "rejected"],
    ["notify-rejected", "rejected", "always"],
    ...(includeTimeoutBranch
      ? [
          ["first-approval", "timeout-stamp", "timeout"],
          ["timeout-stamp", "timeout-notify", "always"],
          ["timeout-notify", "escalate-sla", "always"],
        ]
      : []),
  ] as const;
  for (const [fromKey, toKey, outcome] of edges) {
    await insertWorkflowTransition(tx, tenantId, {
      workflowVersionId: version.id,
      fromNodeId: ids.get(fromKey)!,
      toNodeId: ids.get(toKey)!,
      outcome,
      schemaVersion: 1,
      createdBy: null,
    });
  }
}

async function fixture(
  opts: {
    target?: "next-approver" | "delegation";
    includeTimeoutBranch?: boolean;
    nextApproverSeparated?: boolean;
    delegateOriginal?: boolean;
    delegateNext?: boolean;
    tenantId?: string;
  } = {},
) {
  const tenantId = opts.tenantId ?? randomUUID();
  await run(tenantId, () => seedActorPrincipalFixtures(authRepo));
  const assigneeUser = await seedUser(tenantId);
  const nextUser = await seedUser(tenantId);
  const delegateUser = await seedUser(tenantId);
  const nextDelegateUser = await seedUser(tenantId);
  const assignee = await seedEmployee(tenantId, { userId: assigneeUser.id });
  const next = await seedEmployee(tenantId, {
    userId: nextUser.id,
    status: opts.nextApproverSeparated === true ? "separated" : "active",
  });
  const delegate = await seedEmployee(tenantId, { userId: delegateUser.id });
  const nextDelegate = await seedEmployee(tenantId, {
    userId: nextDelegateUser.id,
  });
  const subject = await seedEmployee(tenantId);
  const subjectId = randomUUID();
  stubEmployees.set(subjectId, {
    subjectEmployeeId: subject.id,
    assigneeEmployeeId: assignee.id,
  });
  const today = new Date().toISOString().slice(0, 10);
  await run(tenantId, () =>
    rowset.withTx(async (tx) => {
      if (opts.delegateOriginal === true) {
        await rowset.insertDelegation(tx, {
          delegatorId: assignee.id,
          delegateId: delegate.id,
          scope: DELEGATION_SCOPE,
          fromDate: today,
          toDate: "2099-12-31",
          actorId: assigneeUser.id,
        });
      }
      if (opts.delegateNext === true) {
        await rowset.insertDelegation(tx, {
          delegatorId: next.id,
          delegateId: nextDelegate.id,
          scope: DELEGATION_SCOPE,
          fromDate: today,
          toDate: "2099-12-31",
          actorId: nextUser.id,
        });
      }
    }),
  );
  const minted = await run(tenantId, () =>
    wfRepo.withTx(async (tx) => {
      await insertSlaGraph(
        tx,
        tenantId,
        next.id,
        opts.target ?? "next-approver",
        opts.includeTimeoutBranch !== false,
      );
      const triggered = await core.trigger(tx, {
        eventType: "leave.requested",
        delivery: "transactional",
        eventId: randomUUID(),
        payload: { requestId: subjectId },
        type: WORKFLOW_TYPE,
        subjectType: SUBJECT_TYPE,
        requestedBy: null,
        createdBy: null,
      });
      if (triggered.waitTask === undefined) {
        throw new Error("SLA fixture minted no approval task");
      }
      return { instance: triggered.instance, task: triggered.waitTask };
    }),
  );
  return {
    tenantId,
    subjectId,
    assigneeUser,
    nextUser,
    delegateUser,
    nextDelegateUser,
    assignee,
    next,
    delegate,
    nextDelegate,
    subject,
    ...minted,
  };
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

async function processAt(tenantId: string, taskId: string, now: Date) {
  return run(tenantId, () =>
    wfRepo.withTx((tx) => core.processSlaTask(tx, taskId, now)),
  );
}

async function eventsOf(tenantId: string, type: string) {
  return run(tenantId, () =>
    wfRepo.withTx(async (tx) =>
      (await outbox.listEvents(tx)).filter((event) => event.type === type),
    ),
  );
}

async function auditActions(tenantId: string, taskId: string) {
  return run(tenantId, () =>
    orgRepo.withTx(async (tx) =>
      (await orgRepo.listAuditLogs(tx)).filter(
        (row) => row.entityId === taskId,
      ),
    ),
  );
}

beforeAll(async () => {
  if (!DB) return;
  process.env.AUTH_TOKEN_SECRET ??= "spec-secret-".padEnd(48, "x");
  process.env.KMS_MASTER_KEY ??= "cd".repeat(32);
  process.env.JOBS_RUNNER_ENABLED = "false";
  process.env.JOBS_MAX_ATTEMPTS = "2";
  process.env.WORKFLOW_SLA_BATCH = "1";
  process.env.CONSISTENCY_SCAN_PAGE = "1";
  app = await bootContext();
  context = app.get(TenantContext);
  admin = app.get(WorkflowAdminService);
  core = app.get(WorkflowCoreService);
  wfRepo = app.get(WorkflowRepository);
  employees = app.get(EmployeeRepository);
  rowset = app.get(EmployeeRowsetRepository);
  orgRepo = app.get(OrgRepository);
  authRepo = app.get(AuthRepository);
  outbox = app.get(OutboxService);
  notificationRepo = app.get(NotificationRepository);
  consistency = app.get(ConsistencyService);
  consistencyRepo = app.get(ConsistencyRepository);
  runner = app.get(JobRunnerService);
  jobRepo = app.get(JobRepository);
  leaveRepo = app.get(LeaveRepository);
  webhooks = app.get(WebhookService);
  webhookRepo = app.get(WebhookRepository);
  configService = app.get(ConfigService);
  owner = await connectErasure(process.env.MIGRATION_DATABASE_URL!);
  core.registerSubject(SPEC_BINDING);
});

afterAll(async () => {
  if (!DB) return;
  core.clearSubjects();
  stubEmployees.clear();
  await owner?.end().catch(() => {});
  await app.close();
});

describe("workflow.sla — deterministic reminder/timeout/escalation sweep", () => {
  envIt(
    "fires reminder at T once, timeout branch at 2T once, keeps the approval pending, and derives notifications only through the outbox",
    { timeout: TEST_TIMEOUT },
    async () => {
      const f = await fixture({ delegateOriginal: true });
      const reminderDue = f.task.reminderDueAt!;
      const timeoutDue = f.task.timeoutDueAt!;
      expect(reminderDue).toBeInstanceOf(Date);
      expect(timeoutDue.getTime()).toBeGreaterThan(reminderDue.getTime());

      const early = await processAt(
        f.tenantId,
        f.task.id,
        new Date(reminderDue.getTime() - 1),
      );
      expect(early.reminded).toBe(false);
      expect(early.timedOut).toBe(false);
      expect(await eventsOf(f.tenantId, "workflow.task.reminded")).toHaveLength(
        0,
      );

      const reminded = await processAt(f.tenantId, f.task.id, reminderDue);
      expect(reminded.reminded).toBe(true);
      const events = await eventsOf(f.tenantId, "workflow.task.reminded");
      expect(events).toHaveLength(1);
      expect(events[0]!.payload).toMatchObject({
        workflowTaskId: f.task.id,
        assigneeEmployeeId: f.assignee.id,
      });
      expect(events[0]!.payload).toMatchObject({
        recipientEmployeeIds: expect.arrayContaining([
          f.assignee.id,
          f.delegate.id,
        ]),
      });

      // State-guard retry: neither the stamp nor the event doubles.
      const retry = await processAt(
        f.tenantId,
        f.task.id,
        new Date(reminderDue.getTime() + 1_000),
      );
      expect(retry.reminded).toBe(false);
      expect(await eventsOf(f.tenantId, "workflow.task.reminded")).toHaveLength(
        1,
      );

      await run(f.tenantId, () => outbox.drainPending(f.tenantId));
      const reminderRows = await run(f.tenantId, () =>
        notificationRepo.withTx(async (tx) => ({
          assignee: await notificationRepo.listNotificationsPage(tx, {
            userId: f.assigneeUser.id,
            limit: 20,
          }),
          delegate: await notificationRepo.listNotificationsPage(tx, {
            userId: f.delegateUser.id,
            limit: 20,
          }),
        })),
      );
      expect(
        reminderRows.assignee.filter(
          (n) => n.type === "workflow.task.reminded",
        ),
      ).toHaveLength(1);
      expect(
        reminderRows.delegate.filter(
          (n) => n.type === "workflow.task.reminded",
        ),
      ).toHaveLength(1);

      const timedOut = await processAt(f.tenantId, f.task.id, timeoutDue);
      expect(timedOut.timedOut).toBe(true);
      expect(timedOut.timeoutBranchExecuted).toBe(true);
      expect(timedOut.escalated).toBe(true);

      const task = await run(f.tenantId, () =>
        wfRepo.withTx((tx) => wfRepo.findWorkflowTaskById(tx, f.task.id)),
      );
      expect(task?.status).toBe("pending"); // timeout never auto-decides
      expect(task?.assigneeEmployeeId).toBe(f.assignee.id); // additive, not reassignment
      expect(task?.escalatedToEmployeeId).toBe(f.next.id);
      expect(task?.remindedAt).not.toBeNull();
      expect(task?.timedOutAt).not.toBeNull();
      expect(task?.escalatedAt).not.toBeNull();

      expect(
        await eventsOf(f.tenantId, "workflow.task.timed-out"),
      ).toHaveLength(1);
      expect(
        await eventsOf(f.tenantId, "workflow.task.escalated"),
      ).toHaveLength(1);
      expect(
        await eventsOf(f.tenantId, "workflow.notification.requested"),
      ).toHaveLength(1);

      const logs = await auditActions(f.tenantId, f.task.id);
      for (const action of [
        "workflow.task.reminded",
        "workflow.task.timed-out",
        "workflow.task.escalated",
      ]) {
        expect(logs.some((row) => row.action === action)).toBe(true);
      }

      const second = await processAt(
        f.tenantId,
        f.task.id,
        new Date(timeoutDue.getTime() + 60_000),
      );
      expect(second.timedOut).toBe(false);
      expect(second.escalated).toBe(false);
      expect(
        await eventsOf(f.tenantId, "workflow.task.timed-out"),
      ).toHaveLength(1);
      expect(
        await eventsOf(f.tenantId, "workflow.task.escalated"),
      ).toHaveLength(1);

      await run(f.tenantId, () => outbox.drainPending(f.tenantId));
      const escalatedRows = await run(f.tenantId, () =>
        notificationRepo.withTx((tx) =>
          notificationRepo.listNotificationsPage(tx, {
            userId: f.nextUser.id,
            limit: 20,
          }),
        ),
      );
      expect(
        escalatedRows.filter((n) => n.type === "workflow.task.escalated"),
      ).toHaveLength(1);
    },
  );

  envIt(
    "claim → user decision → execution is a no-op, and a cancelled task is a no-op",
    { timeout: TEST_TIMEOUT },
    async () => {
      const decidedFixture = await fixture();
      const due = decidedFixture.task.timeoutDueAt!;
      const claimed = await run(decidedFixture.tenantId, () =>
        wfRepo.withTx((tx) => core.listDueSlaTasks(tx, due, 25)),
      );
      expect(claimed.some((task) => task.id === decidedFixture.task.id)).toBe(
        true,
      );
      const decision = await run(decidedFixture.tenantId, () =>
        wfRepo.withTx((tx) =>
          core.decide(tx, decidedFixture.task.id, {
            decision: "approved",
            actor: actor(decidedFixture.tenantId, {
              userId: decidedFixture.assigneeUser.id,
            }),
          }),
        ),
      );
      expect(decision.task.status).toBe("approved");
      const late = await processAt(
        decidedFixture.tenantId,
        decidedFixture.task.id,
        new Date(due.getTime() + 1_000),
      );
      expect(late.noOp).toBe(true);
      expect(
        await eventsOf(decidedFixture.tenantId, "workflow.task.timed-out"),
      ).toHaveLength(0);

      const cancelledFixture = await fixture();
      await run(cancelledFixture.tenantId, () =>
        wfRepo.withTx((tx) =>
          core.cancel(
            tx,
            cancelledFixture.instance.id,
            actor(cancelledFixture.tenantId),
          ),
        ),
      );
      const cancelled = await processAt(
        cancelledFixture.tenantId,
        cancelledFixture.task.id,
        new Date(cancelledFixture.task.timeoutDueAt!.getTime() + 1_000),
      );
      expect(cancelled.noOp).toBe(true);
      expect(
        await eventsOf(cancelledFixture.tenantId, "workflow.task.timed-out"),
      ).toHaveLength(0);
      expect(
        await eventsOf(
          cancelledFixture.tenantId,
          "workflow.instance.cancelled",
        ),
      ).toHaveLength(1);
    },
  );

  envIt(
    "legacy conversion is exactly-once: backfill pins NULL rows, emits nothing, and a converged re-run is a no-op",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = randomUUID();
      await run(tenantId, () => seedActorPrincipalFixtures(authRepo));
      const assigneeUser = await seedUser(tenantId);
      const assignee = await seedEmployee(tenantId, {
        userId: assigneeUser.id,
      });
      const subject = await seedEmployee(tenantId);
      const subjectId = randomUUID();
      stubEmployees.set(subjectId, {
        subjectEmployeeId: subject.id,
        assigneeEmployeeId: assignee.id,
      });
      const minted = await run(tenantId, () =>
        wfRepo.withTx(async (tx) => {
          await ensureBuiltInWorkflowGraph(tx, tenantId);
          const triggered = await core.trigger(tx, {
            eventType: "leave.requested",
            delivery: "transactional",
            eventId: randomUUID(),
            payload: { requestId: subjectId },
            type: WORKFLOW_TYPE,
            subjectType: SUBJECT_TYPE,
            requestedBy: null,
            createdBy: null,
          });
          if (triggered.waitTask === undefined) {
            throw new Error("built-in fixture minted no approval task");
          }
          return { instance: triggered.instance, task: triggered.waitTask };
        }),
      );
      const eventsBefore = await run(tenantId, () =>
        wfRepo.withTx((tx) => outbox.listEvents(tx)),
      );
      await run(tenantId, () =>
        wfRepo.withTx(async (tx) => {
          await tx.execute(sql`
            UPDATE business.workflow_instances
               SET workflow_definition_id = NULL,
                   workflow_version_id = NULL,
                   current_node_id = NULL,
                   updated_at = now()
             WHERE id = ${minted.instance.id}
          `);
          await tx.execute(sql`
            UPDATE business.workflow_tasks
               SET workflow_node_id = NULL, updated_at = now()
             WHERE id = ${minted.task.id}
          `);
        }),
      );

      const first = await run(tenantId, () =>
        wfRepo.withTx((tx) => core.backfillLegacyRows(tx)),
      );
      expect(first).toEqual({
        instancesPinned: 1,
        tasksPinned: 1,
        remainingInstances: 0,
        remainingTasks: 0,
      });
      const eventsAfterFirst = await run(tenantId, () =>
        wfRepo.withTx((tx) => outbox.listEvents(tx)),
      );
      expect(eventsAfterFirst.map((event) => event.id)).toEqual(
        eventsBefore.map((event) => event.id),
      );

      const second = await run(tenantId, () =>
        wfRepo.withTx((tx) => core.backfillLegacyRows(tx)),
      );
      expect(second).toEqual({
        instancesPinned: 0,
        tasksPinned: 0,
        remainingInstances: 0,
        remainingTasks: 0,
      });
      const converged = await run(tenantId, () =>
        wfRepo.withTx(async (tx) => ({
          instance: await wfRepo.findWorkflowInstanceById(
            tx,
            minted.instance.id,
          ),
          task: await wfRepo.findWorkflowTaskById(tx, minted.task.id),
        })),
      );
      expect(converged.instance?.workflowDefinitionId).not.toBeNull();
      expect(converged.instance?.workflowVersionId).not.toBeNull();
      expect(converged.instance?.currentNodeId).not.toBeNull();
      expect(converged.task?.workflowNodeId).not.toBeNull();
      expect(
        (converged.instance?.context as Record<string, unknown>)["migration"],
      ).toMatchObject({ legacyBackfill: true });
    },
  );

  envIt(
    "§17.2 lifecycle events emit in-transaction: a terminal-hook failure rolls back state and event together",
    { timeout: TEST_TIMEOUT },
    async () => {
      const f = await fixture({ includeTimeoutBranch: false });
      expect(
        await eventsOf(f.tenantId, "workflow.instance.started"),
      ).toHaveLength(1);
      expect(await eventsOf(f.tenantId, "workflow.task.assigned")).toHaveLength(
        1,
      );
      const originalPostTerminal = SPEC_BINDING.postTerminal;
      SPEC_BINDING.postTerminal = () =>
        Promise.reject(new Error("spec terminal failure"));
      try {
        await expect(
          run(f.tenantId, () =>
            wfRepo.withTx((tx) =>
              core.decide(tx, f.task.id, {
                decision: "rejected",
                comment: "spec rejection",
                actor: actor(f.tenantId, { userId: f.assigneeUser.id }),
              }),
            ),
          ),
        ).rejects.toThrow("spec terminal failure");
      } finally {
        SPEC_BINDING.postTerminal = originalPostTerminal;
      }
      const locked = await run(f.tenantId, () =>
        wfRepo.withTx(async (tx) => ({
          instance: await wfRepo.findWorkflowInstanceById(tx, f.instance.id),
          task: await wfRepo.findWorkflowTaskById(tx, f.task.id),
        })),
      );
      expect(locked.instance?.status).toBe("pending");
      expect(locked.task?.status).toBe("pending");
      expect(await eventsOf(f.tenantId, "workflow.task.decided")).toHaveLength(
        0,
      );
      expect(
        await eventsOf(f.tenantId, "workflow.instance.completed"),
      ).toHaveLength(0);

      const subscription = await run(f.tenantId, () =>
        webhooks.create(
          {
            url: "https://1.1.1.1/workflow-task-decided",
            events: ["workflow.task.decided"],
          },
          actor(f.tenantId, { permissions: ["webhook:write"] }),
          {},
        ),
      );
      await run(f.tenantId, () =>
        wfRepo.withTx((tx) =>
          core.decide(tx, f.task.id, {
            decision: "rejected",
            comment: "spec rejection",
            actor: actor(f.tenantId, { userId: f.assigneeUser.id }),
          }),
        ),
      );
      const decidedEvents = await eventsOf(f.tenantId, "workflow.task.decided");
      expect(decidedEvents).toHaveLength(1);
      expect(
        await eventsOf(f.tenantId, "workflow.instance.rejected"),
      ).toHaveLength(1);
      await run(f.tenantId, () => outbox.drainPending(f.tenantId));
      const deliveries = await run(f.tenantId, () =>
        webhookRepo.withTx((tx) =>
          webhookRepo.listDeliveries(tx, {
            subscriptionId: subscription.subscription.id,
          }),
        ),
      );
      expect(
        deliveries.some(
          (delivery) => delivery.outboxEventId === decidedEvents[0]!.id,
        ),
      ).toBe(true);
    },
  );

  envIt(
    "§8.4 authority matrix: original assignee, escalated employee, delegates of either, and the override fallback can win the still-pending approval",
    { timeout: TEST_TIMEOUT },
    async () => {
      const modes = [
        "original",
        "escalated",
        "original-delegate",
        "escalated-delegate",
        "override",
      ] as const;
      for (const mode of modes) {
        const f = await fixture({
          delegateOriginal: mode === "original-delegate",
          delegateNext: mode === "escalated-delegate",
        });
        await processAt(f.tenantId, f.task.id, f.task.timeoutDueAt!);
        const actingUser =
          mode === "original"
            ? f.assigneeUser
            : mode === "escalated"
              ? f.nextUser
              : mode === "original-delegate"
                ? f.delegateUser
                : mode === "escalated-delegate"
                  ? f.nextDelegateUser
                  : await seedUser(f.tenantId);
        const acting = actor(f.tenantId, {
          userId: actingUser.id,
          permissions: mode === "override" ? [OVERRIDE_KEY] : [],
        });
        const inbox = await run(f.tenantId, () =>
          core.listDecideableTasks(acting),
        );
        expect(inbox.some((row) => row.task.id === f.task.id)).toBe(true);
        const out = await run(f.tenantId, () =>
          wfRepo.withTx((tx) =>
            core.decide(tx, f.task.id, { decision: "approved", actor: acting }),
          ),
        );
        expect(out.task.decidedBy).toBe(actingUser.id);
        expect(out.task.status).toBe("approved");
        if (mode === "override") expect(out.via).toBe("override");
        else if (mode.includes("delegate")) expect(out.via).toBe("delegate");
        else expect(out.via).toBe("assignee");
      }
    },
  );

  envIt(
    "delegation escalation notifies covering delegates without rewriting authority; unresolved escalation parks with a journal-only finding",
    { timeout: TEST_TIMEOUT },
    async () => {
      const delegated = await fixture({
        target: "delegation",
        delegateOriginal: true,
      });
      await processAt(
        delegated.tenantId,
        delegated.task.id,
        delegated.task.timeoutDueAt!,
      );
      const task = await run(delegated.tenantId, () =>
        wfRepo.withTx((tx) =>
          wfRepo.findWorkflowTaskById(tx, delegated.task.id),
        ),
      );
      expect(task?.assigneeEmployeeId).toBe(delegated.assignee.id);
      expect(task?.escalatedToEmployeeId).toBeNull();
      expect(task?.escalationTarget).toBe("delegation");
      const escalationEvents = await eventsOf(
        delegated.tenantId,
        "workflow.task.escalated",
      );
      expect(escalationEvents).toHaveLength(1);
      expect(escalationEvents[0]!.payload).toMatchObject({
        recipientEmployeeIds: [delegated.delegate.id],
        escalatedToEmployeeId: null,
      });

      const unresolved = await fixture({ nextApproverSeparated: true });
      await processAt(
        unresolved.tenantId,
        unresolved.task.id,
        unresolved.task.timeoutDueAt!,
      );
      const unresolvedTask = await run(unresolved.tenantId, () =>
        wfRepo.withTx((tx) =>
          wfRepo.findWorkflowTaskById(tx, unresolved.task.id),
        ),
      );
      expect(unresolvedTask?.escalatedAt).not.toBeNull();
      expect(unresolvedTask?.escalatedToEmployeeId).toBeNull();
      const findings = await run(unresolved.tenantId, () =>
        consistencyRepo.withTx((tx) =>
          consistencyRepo.listFindingsPage(tx, {
            kind: "workflow.escalation.unresolved",
            status: "open",
            limit: 10,
          }),
        ),
      );
      expect(findings).toHaveLength(1);
      expect(findings[0]!.detail).toMatchObject({
        workflowTaskId: unresolved.task.id,
        escalationTarget: "next-approver",
      });

      // PR#94 retention — the sweep journals the finding once; the scan
      // must NOT resolve it by absence while the approval is still
      // pending and unrescued.
      await run(unresolved.tenantId, () => consistency.runScan());
      const retained = await run(unresolved.tenantId, () =>
        consistencyRepo.withTx((tx) =>
          consistencyRepo.listFindingsPage(tx, {
            kind: "workflow.escalation.unresolved",
            status: "open",
            limit: 10,
          }),
        ),
      );
      expect(retained).toHaveLength(1);

      // Once the first decision lands, the task leaves pending — the
      // scan stops reproducing the fingerprint and the journal closes.
      const deciding = actor(unresolved.tenantId, {
        userId: unresolved.assigneeUser.id,
        permissions: [],
      });
      await run(unresolved.tenantId, () =>
        wfRepo.withTx((tx) =>
          core.decide(tx, unresolved.task.id, {
            decision: "approved",
            actor: deciding,
          }),
        ),
      );
      await run(unresolved.tenantId, () => consistency.runScan());
      const closed = await run(unresolved.tenantId, () =>
        consistencyRepo.withTx((tx) =>
          consistencyRepo.listFindingsPage(tx, {
            kind: "workflow.escalation.unresolved",
            status: "resolved",
            limit: 10,
          }),
        ),
      );
      expect(closed).toHaveLength(1);
    },
  );

  envIt(
    "no timeout edge means no side branch, while the timeout visit still stamps once and never auto-decides",
    { timeout: TEST_TIMEOUT },
    async () => {
      const f = await fixture({ includeTimeoutBranch: false });
      const out = await processAt(f.tenantId, f.task.id, f.task.timeoutDueAt!);
      expect(out.timedOut).toBe(true);
      expect(out.timeoutBranchExecuted).toBe(false);
      const task = await run(f.tenantId, () =>
        wfRepo.withTx((tx) => wfRepo.findWorkflowTaskById(tx, f.task.id)),
      );
      expect(task?.status).toBe("pending");
      expect(task?.timedOutAt).not.toBeNull();
      expect(task?.escalatedAt).toBeNull();
      expect(
        await eventsOf(f.tenantId, "workflow.task.escalated"),
      ).toHaveLength(0);
    },
  );

  envIt(
    "a failing workflow.sla sweep scans past head-of-line poison to healthy work, retries, and exhausts into last_error",
    { timeout: TEST_TIMEOUT },
    async () => {
      const f = await fixture({ tenantId: jobTenant });
      const healthySubjectId = randomUUID();
      stubEmployees.set(healthySubjectId, {
        subjectEmployeeId: f.subject.id,
        assigneeEmployeeId: f.assignee.id,
      });
      const healthy = await run(jobTenant, () =>
        wfRepo.withTx(async (tx) => {
          const triggered = await core.trigger(tx, {
            eventType: "leave.requested",
            delivery: "transactional",
            eventId: randomUUID(),
            payload: { requestId: healthySubjectId },
            type: WORKFLOW_TYPE,
            subjectType: SUBJECT_TYPE,
            requestedBy: null,
            createdBy: null,
          });
          if (triggered.waitTask === undefined) {
            throw new Error("healthy SLA fixture minted no approval task");
          }
          await updateWorkflowTaskSlaSchedule(tx, triggered.waitTask.id, {
            reminderDueAt: new Date(),
          });
          return { instance: triggered.instance, task: triggered.waitTask };
        }),
      );
      await run(jobTenant, () =>
        wfRepo.withTx(async (tx) => {
          const nodes = await wfRepo.listWorkflowNodesByVersion(
            tx,
            f.instance.workflowVersionId!,
          );
          const escalate = nodes.find((node) => node.key === "escalate-sla");
          expect(escalate).toBeDefined();
          // Runtime-validation poison: the row shape remains present, but the
          // pinned escalate config no longer satisfies the closed grammar.
          await updateWorkflowNodeConfig(tx, escalate!.id, { target: "bogus" });
          const overdue = new Date(Date.now() - 3_600_000);
          await updateWorkflowTaskSlaSchedule(tx, f.task.id, {
            reminderDueAt: overdue,
            timeoutDueAt: overdue,
          });
        }),
      );

      await runner.tickTenant(jobTenant as TenantId);
      let rows = await run(jobTenant, () =>
        jobRepo.withTx((tx) =>
          jobRepo.listScheduledJobsByType(tx, "workflow.sla"),
        ),
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]!.status).toBe("pending");
      expect(rows[0]!.attempts).toBe(1);
      expect(rows[0]!.lastError).toContain("workflow.sla");

      await run(jobTenant, () =>
        jobRepo.withTx(async (tx) => {
          await jobRepo.rescheduleJob(tx, rows[0]!.id, new Date(), new Date());
        }),
      );
      await runner.tickTenant(jobTenant as TenantId);
      rows = await run(jobTenant, () =>
        jobRepo.withTx((tx) =>
          jobRepo.listScheduledJobsByType(tx, "workflow.sla"),
        ),
      );
      expect(rows[0]!.status).toBe("failed");
      expect(rows[0]!.attempts).toBe(2);
      expect(rows[0]!.lastError).toContain("workflow.sla");

      // The healthy task committed on the first, partially failed pass.
      // The retry no-ops on its state stamp rather than double-sending.
      const reminderEvents = (
        await eventsOf(jobTenant, "workflow.task.reminded")
      ).filter(
        (event) =>
          (event.payload as Record<string, unknown>)["workflowTaskId"] ===
          healthy.task.id,
      );
      expect(reminderEvents).toHaveLength(1);
      await run(jobTenant, () => outbox.drainPending(jobTenant));
      const healthyNotifications = await run(jobTenant, () =>
        notificationRepo.withTx((tx) =>
          notificationRepo.listNotificationsPage(tx, {
            userId: f.assigneeUser.id,
            limit: 50,
          }),
        ),
      );
      expect(
        healthyNotifications.filter((row) => {
          const payload = row.payload as Record<string, unknown>;
          return (
            row.type === "workflow.task.reminded" &&
            payload["taskId"] === healthy.task.id
          );
        }),
      ).toHaveLength(1);
    },
  );
});

describe("workflow consistency lane — W5 + registry shrink", () => {
  envIt(
    "W5 journals planted SLA drift and resolves by absence; registry shrink under an in-flight instance journals and resolves",
    { timeout: TEST_TIMEOUT },
    async () => {
      const f = await fixture();
      await run(f.tenantId, () =>
        wfRepo.withTx(async (tx) => {
          await updateWorkflowTaskSlaSchedule(tx, f.task.id, {
            reminderDueAt: new Date(
              f.task.reminderDueAt!.getTime() + 3_600_000,
            ),
          });
        }),
      );
      let scan = await run(f.tenantId, () => consistency.runScan());
      expect(
        scan.warnings.some((w) => w.kind === "workflow.task.sla-drift"),
      ).toBe(true);
      let rows = await run(f.tenantId, () =>
        consistencyRepo.withTx((tx) =>
          consistencyRepo.listFindingsPage(tx, {
            kind: "workflow.task.sla-drift",
            status: "open",
            limit: 10,
          }),
        ),
      );
      expect(rows).toHaveLength(1);

      await run(f.tenantId, () =>
        wfRepo.withTx(async (tx) => {
          await updateWorkflowTaskSlaSchedule(tx, f.task.id, {
            reminderDueAt: f.task.reminderDueAt,
          });
        }),
      );
      await run(f.tenantId, () => consistency.runScan());
      rows = await run(f.tenantId, () =>
        consistencyRepo.withTx((tx) =>
          consistencyRepo.listFindingsPage(tx, {
            kind: "workflow.task.sla-drift",
            status: "resolved",
            limit: 10,
          }),
        ),
      );
      expect(rows).toHaveLength(1);

      // PR#94 W5 scan shape — the eligible set is filtered in SQL and
      // keyset-paged (CONSISTENCY_SCAN_PAGE=1 in this suite). The DECIDED
      // older first task must not crowd the newer eligible row out of the
      // scan: decide it, then plant drift on the freshly minted second
      // approval (no SLA on its pinned node — a non-null reminderDueAt is
      // drift in the other direction).
      const deciding = actor(f.tenantId, {
        userId: f.assigneeUser.id,
        permissions: [],
      });
      await run(f.tenantId, () =>
        wfRepo.withTx((tx) =>
          core.decide(tx, f.task.id, { decision: "approved", actor: deciding }),
        ),
      );
      const instanceTasks = await run(f.tenantId, () =>
        wfRepo.withTx((tx) =>
          wfRepo.listWorkflowTasksByInstance(tx, f.instance.id),
        ),
      );
      const secondApproval = instanceTasks.find(
        (row) => row.status === "pending" && row.id !== f.task.id,
      );
      expect(secondApproval).toBeDefined();
      await run(f.tenantId, () =>
        wfRepo.withTx(async (tx) => {
          await updateWorkflowTaskSlaSchedule(tx, secondApproval!.id, {
            reminderDueAt: new Date(),
          });
        }),
      );
      scan = await run(f.tenantId, () => consistency.runScan());
      expect(
        scan.warnings.some(
          (w) =>
            w.kind === "workflow.task.sla-drift" &&
            w.detail["workflowTaskId"] === secondApproval!.id,
        ),
      ).toBe(true);

      const originalTargets = SPEC_BINDING.updateTargets;
      try {
        (
          SPEC_BINDING as { updateTargets: typeof originalTargets }
        ).updateTargets = {};
        scan = await run(f.tenantId, () => consistency.runScan());
        expect(
          scan.warnings.some((w) => w.kind === "workflow.registry-shrink"),
        ).toBe(true);
      } finally {
        (
          SPEC_BINDING as { updateTargets: typeof originalTargets }
        ).updateTargets = originalTargets;
      }
      await run(f.tenantId, () => consistency.runScan());
      const shrinkRows = await run(f.tenantId, () =>
        consistencyRepo.withTx((tx) =>
          consistencyRepo.listFindingsPage(tx, {
            kind: "workflow.registry-shrink",
            status: "resolved",
            limit: 10,
          }),
        ),
      );
      expect(shrinkRows.length).toBeGreaterThan(0);
    },
  );

  envIt(
    "the W5 keyset cannot stall on sub-millisecond legacy timestamps — the id-only cursor is precision-immune",
    { timeout: TEST_TIMEOUT },
    async () => {
      const f = await fixture();
      // The defect shape: rows whose created_at carries database-minted
      // microseconds (the column's defaultNow). A (createdAt, id) cursor
      // round-trips through the JS driver's millisecond precision, so the
      // truncated cursor re-matched the boundary row on every page — at a
      // full-page collision (CONSISTENCY_SCAN_PAGE=1 here) the scan looped
      // forever and never journaled anything. The id-only keyset has no
      // timestamp round-trip at all.
      await run(f.tenantId, () =>
        wfRepo.withTx(async (tx) => {
          await updateWorkflowTaskCreatedAt(
            tx,
            f.task.id,
            "2026-01-05 10:00:00.123456+00",
          );
        }),
      );
      // The created_at shift itself IS the drift plant: the minted
      // reminderDueAt no longer matches createdAt + T.
      const scan = await run(f.tenantId, () => consistency.runScan());
      expect(
        scan.warnings.some(
          (w) =>
            w.kind === "workflow.task.sla-drift" &&
            w.detail["workflowTaskId"] === f.task.id,
        ),
      ).toBe(true);
    },
  );
  envIt(
    "an in-flight instance completes on pinned v1 after v2 publishes; registry shrink rejects new triggers fail-closed and journals the in-flight instance",
    { timeout: TEST_TIMEOUT },
    async () => {
      const f = await fixture({ includeTimeoutBranch: false });
      const victim = await fixture({ includeTimeoutBranch: false });
      const v1Id = f.instance.workflowVersionId;
      expect(v1Id).not.toBeNull();
      await run(f.tenantId, () =>
        wfRepo.withTx(async (tx) => {
          await updateWorkflowVersion(
            tx,
            v1Id!,
            { status: "superseded" },
            "published",
          );
          const v2 = await insertWorkflowVersion(tx, f.tenantId, {
            workflowDefinitionId: f.instance.workflowDefinitionId!,
            version: 2,
            schemaVersion: 1,
            status: "published",
            publishedAt: new Date(),
            publishedBy: null,
            createdBy: null,
          });
          const start = await insertWorkflowNode(tx, f.tenantId, {
            workflowVersionId: v2.id,
            key: "start",
            type: "trigger",
            config: { eventType: "leave.requested", delivery: "transactional" },
            schemaVersion: 1,
            createdBy: null,
          });
          const apply = await insertWorkflowNode(tx, f.tenantId, {
            workflowVersionId: v2.id,
            key: "apply",
            type: "update-field",
            config: { target: "leave.request.apply-approval", value: null },
            schemaVersion: 1,
            createdBy: null,
          });
          const done = await insertWorkflowNode(tx, f.tenantId, {
            workflowVersionId: v2.id,
            key: "done",
            type: "complete",
            config: { outcome: "approved" },
            schemaVersion: 1,
            createdBy: null,
          });
          for (const [fromNodeId, toNodeId, outcome] of [
            [start.id, apply.id, "always"],
            [apply.id, done.id, "always"],
          ] as const) {
            await insertWorkflowTransition(tx, f.tenantId, {
              workflowVersionId: v2.id,
              fromNodeId,
              toNodeId,
              outcome,
              schemaVersion: 1,
              createdBy: null,
            });
          }
        }),
      );

      const firstActor = actor(f.tenantId, { userId: f.assigneeUser.id });
      await run(f.tenantId, () =>
        wfRepo.withTx((tx) =>
          core.decide(tx, f.task.id, {
            decision: "approved",
            actor: firstActor,
          }),
        ),
      );
      const tasks = await run(f.tenantId, () =>
        wfRepo.withTx((tx) =>
          wfRepo.listWorkflowTasksByInstance(tx, f.instance.id),
        ),
      );
      const second = tasks.find(
        (row) => row.status === "pending" && row.id !== f.task.id,
      );
      expect(second).toBeDefined();
      const secondActor = actor(f.tenantId, { userId: f.nextUser.id });
      const completed = await run(f.tenantId, () =>
        wfRepo.withTx((tx) =>
          core.decide(tx, second!.id, {
            decision: "approved",
            actor: secondActor,
          }),
        ),
      );
      expect(completed.instance.workflowVersionId).toBe(v1Id);
      expect(completed.instance.status).toBe("approved");
      expect(
        (await eventsOf(f.tenantId, "workflow.task.decided")).some((event) =>
          [f.task.id, second!.id].includes(
            String(
              (event.payload as Record<string, unknown>)["workflowTaskId"],
            ),
          ),
        ),
      ).toBe(true);
      expect(
        (await eventsOf(f.tenantId, "workflow.instance.completed")).some(
          (event) =>
            (event.payload as Record<string, unknown>)["workflowInstanceId"] ===
            f.instance.id,
        ),
      ).toBe(true);
      expect(
        (await eventsOf(f.tenantId, "workflow.task.completed")).some(
          (event) =>
            (event.payload as Record<string, unknown>)["workflowInstanceId"] ===
            f.instance.id,
        ),
      ).toBe(true);

      const originalTargets = SPEC_BINDING.updateTargets;
      try {
        (
          SPEC_BINDING as { updateTargets: typeof originalTargets }
        ).updateTargets = {};
        const shrunkSubject = randomUUID();
        stubEmployees.set(shrunkSubject, {
          subjectEmployeeId: victim.subject.id,
          assigneeEmployeeId: victim.assignee.id,
        });
        let code: string | undefined;
        try {
          await run(f.tenantId, () =>
            wfRepo.withTx((tx) =>
              core.trigger(tx, {
                eventType: "leave.requested",
                delivery: "transactional",
                eventId: randomUUID(),
                payload: { requestId: shrunkSubject },
                type: WORKFLOW_TYPE,
                subjectType: SUBJECT_TYPE,
                requestedBy: null,
                createdBy: null,
              }),
            ),
          );
        } catch (error) {
          const response = (
            error as { getResponse?: () => unknown }
          ).getResponse?.();
          code =
            typeof response === "object" && response !== null
              ? (response as { code?: string }).code
              : undefined;
        }
        expect(code).toBe("WORKFLOW_DEFINITION_UNAVAILABLE");
        const scan = await run(victim.tenantId, () => consistency.runScan());
        expect(
          scan.warnings.some(
            (w) =>
              w.kind === "workflow.registry-shrink" &&
              w.detail["workflowInstanceId"] === victim.instance.id,
          ),
        ).toBe(true);
      } finally {
        (
          SPEC_BINDING as { updateTargets: typeof originalTargets }
        ).updateTargets = originalTargets;
      }
    },
  );

  envIt(
    "W1/W2/W3/W4/R1/R2 journal planted drift at the contract severities and resolve by absence",
    { timeout: TEST_TIMEOUT },
    async () => {
      const f = await fixture({ includeTimeoutBranch: false });
      const danglingNodeId = randomUUID();
      const artifactFileId = randomUUID();
      const reportKey = `r1-${randomUUID().slice(0, 8)}`;
      let uncoveredRequestId = "";
      let staleExecutionId = "";
      let linkageExecutionId = "";
      let duplicateVersionId = "";
      let publishedIndexDropped = false;
      let reportFileFkDropped = false;

      const restorePublishedUnique = async () => {
        if (duplicateVersionId !== "") {
          await ownerQuery(
            f.tenantId,
            `DELETE FROM business.workflow_versions
              WHERE tenant_id = $1 AND id = $2`,
            [f.tenantId, duplicateVersionId],
          );
          duplicateVersionId = "";
        }
        if (publishedIndexDropped) {
          await ownerQuery(
            f.tenantId,
            `CREATE UNIQUE INDEX IF NOT EXISTS workflow_versions_one_published_per_definition
               ON business.workflow_versions (tenant_id, workflow_definition_id)
               WHERE status = 'published'`,
          );
          publishedIndexDropped = false;
        }
      };
      const restoreReportFileFk = async () => {
        if (!reportFileFkDropped) return;
        if (linkageExecutionId !== "") {
          await ownerQuery(
            f.tenantId,
            `UPDATE business.report_executions
                SET file_object_id = NULL, updated_at = now()
              WHERE tenant_id = $1 AND id = $2`,
            [f.tenantId, linkageExecutionId],
          );
        }
        await ownerQuery(
          f.tenantId,
          `DO $$
           BEGIN
             IF NOT EXISTS (
               SELECT 1 FROM pg_constraint c
               JOIN pg_class t ON t.oid = c.conrelid
               JOIN pg_namespace n ON n.oid = t.relnamespace
              WHERE n.nspname = 'business' AND t.relname = 'report_executions'
                AND c.conname = 'report_executions_tenant_id_file_object_id_fkey'
             ) THEN
               ALTER TABLE business.report_executions
                 ADD CONSTRAINT report_executions_tenant_id_file_object_id_fkey
                 FOREIGN KEY (tenant_id, file_object_id)
                 REFERENCES business.file_objects (tenant_id, id)
                 ON DELETE RESTRICT;
             END IF;
           END $$`,
        );
        reportFileFkDropped = false;
      };

      try {
        await ownerQuery(
          f.tenantId,
          `DROP INDEX IF EXISTS business.workflow_versions_one_published_per_definition`,
        );
        publishedIndexDropped = true;
        duplicateVersionId = await run(f.tenantId, () =>
          wfRepo.withTx(async (tx) => {
            const duplicate = await insertWorkflowVersion(tx, f.tenantId, {
              workflowDefinitionId: f.instance.workflowDefinitionId!,
              version: 2,
              schemaVersion: 1,
              status: "published",
              publishedAt: new Date(),
              createdBy: null,
            });
            return duplicate.id;
          }),
        );

        await run(f.tenantId, () =>
          wfRepo.withTx(async (tx) => {
            await insertWorkflowNode(tx, f.tenantId, {
              workflowVersionId: f.instance.workflowVersionId!,
              key: "orphaned-node",
              type: "complete",
              config: { outcome: "completed" },
              schemaVersion: 1,
              createdBy: null,
            });
            await tx.execute(sql`
              UPDATE business.workflow_instances
                 SET current_node_id = ${danglingNodeId}, updated_at = now()
               WHERE id = ${f.instance.id}
            `);

            const leaveType = await leaveRepo.insertLeaveType(tx, {
              code: `W3${randomUUID().slice(0, 8).replaceAll("-", "x")}`,
              name: "W3 fixture",
              unit: "day",
              createdBy: null,
            });
            const uncovered = await leaveRepo.insertLeaveRequest(tx, {
              employeeId: f.subject.id,
              leaveTypeId: leaveType.id,
              startDate: "2099-01-04",
              endDate: "2099-01-04",
              unit: "day",
              amount: "1.00",
              reason: "planted W3 coverage drift",
              status: "submitted",
              createdBy: f.assigneeUser.id,
            });
            uncoveredRequestId = uncovered.id;

            const badColumn = await insertReportDefinition(tx, f.tenantId, {
              key: `${reportKey}-col`,
              version: 1,
              schemaVersion: 1,
              status: "published",
              name: "R1 unresolved column fixture",
              dataSource: "employee",
              definition: {
                columns: [{ key: "no.such.column", label: "Missing" }],
                outputFormats: ["table"],
              },
              createdBy: null,
            });
            for (const [suffix, dataSource, definition] of [
              ["shape", "employee", { columns: [], outputFormats: ["table"] }],
              [
                "source",
                "missing-source",
                {
                  columns: [{ key: "employeeNumber", label: "Number" }],
                  outputFormats: ["table"],
                },
              ],
              [
                "perm",
                "employee",
                {
                  columns: [{ key: "employeeNumber", label: "Number" }],
                  permissions: ["invented:permission"],
                  outputFormats: ["table"],
                },
              ],
            ] as const) {
              await insertReportDefinition(tx, f.tenantId, {
                key: `${reportKey}-${suffix}`,
                version: 1,
                schemaVersion: 1,
                status: "published",
                name: `R1 ${suffix} fixture`,
                dataSource,
                definition,
                createdBy: null,
              });
            }

            const stale = await insertReportExecution(tx, f.tenantId, {
              reportDefinitionId: badColumn.id,
              reportVersion: 1,
              requestedBy: f.assigneeUser.id,
              createdBy: f.assigneeUser.id,
            });
            staleExecutionId = stale.id;
            await tx.execute(sql`
              UPDATE business.report_executions
                 SET status = 'running', started_at = now() - interval '1 hour',
                     updated_at = now()
               WHERE id = ${stale.id}
            `);

            await tx.execute(sql`
              INSERT INTO business.file_objects
                (tenant_id, id, bucket, original_name, mime_declared,
                 mime_detected, size_bytes, status, uploaded_by)
              VALUES
                (${f.tenantId}, ${artifactFileId}, 'report-artifacts',
                 'r2-linkage.csv', 'text/csv', 'text/csv', 4, 'clean',
                 ${f.assigneeUser.id})
            `);
            const linked = await insertReportExecution(tx, f.tenantId, {
              reportDefinitionId: badColumn.id,
              reportVersion: 1,
              requestedBy: f.assigneeUser.id,
              createdBy: f.assigneeUser.id,
            });
            linkageExecutionId = linked.id;
            await tx.execute(sql`
              UPDATE business.report_executions
                 SET status = 'completed', completed_at = now(),
                     file_object_id = ${artifactFileId}, row_count = 1,
                     byte_size = 4, updated_at = now()
               WHERE id = ${linked.id}
            `);
          }),
        );

        await ownerQuery(
          f.tenantId,
          `ALTER TABLE business.report_executions
             DROP CONSTRAINT IF EXISTS report_executions_tenant_id_file_object_id_fkey`,
        );
        reportFileFkDropped = true;
        await ownerQuery(
          f.tenantId,
          `DELETE FROM business.file_objects
            WHERE tenant_id = $1 AND id = $2`,
          [f.tenantId, artifactFileId],
        );

        const scan = await run(f.tenantId, () => consistency.runScan());
        const has = (
          rows: readonly { kind: string; detail: Record<string, unknown> }[],
          kind: string,
          predicate: (detail: Record<string, unknown>) => boolean = () => true,
        ) => rows.some((x) => x.kind === kind && predicate(x.detail));
        expect(
          has(
            scan.errors,
            "workflow.definition.invariant",
            (d) => d["invariant"] === "multiple-live-version",
          ),
        ).toBe(true);
        expect(
          has(
            scan.errors,
            "workflow.definition.invariant",
            (d) =>
              d["invariant"] === "published-graph" &&
              d["workflowVersionId"] === f.instance.workflowVersionId,
          ),
        ).toBe(true);
        expect(has(scan.errors, "workflow.instance.pin-unresolvable")).toBe(
          true,
        );
        expect(
          has(
            scan.errors,
            "leave.request.binding-drift",
            (d) => d["leaveRequestId"] === uncoveredRequestId,
          ),
        ).toBe(true);
        expect(
          has(scan.warnings, "workflow.runtime.legacy-unpinned-instance"),
        ).toBe(false);
        expect(
          has(
            scan.warnings,
            "report.definition.invariant",
            (d) => d["reason"] === "unknown-column",
          ),
        ).toBe(true);
        for (const reason of ["unknown-data-source", "unknown-permission"]) {
          expect(
            has(
              scan.errors,
              "report.definition.invariant",
              (d) => d["reason"] === reason,
            ),
          ).toBe(true);
        }
        expect(
          scan.errors.some((x) => x.kind === "report.definition.invariant"),
        ).toBe(true);
        expect(has(scan.warnings, "report.execution.stale")).toBe(true);
        expect(
          has(
            scan.warnings,
            "report.execution.artifact-linkage",
            (d) => d["reportExecutionId"] === linkageExecutionId,
          ),
        ).toBe(true);

        await run(f.tenantId, () =>
          wfRepo.withTx(async (tx) => {
            await tx.execute(sql`
              UPDATE business.workflow_instances
                 SET current_node_id = NULL,
                     workflow_version_id = NULL,
                     workflow_definition_id = NULL,
                     updated_at = now()
               WHERE id = ${f.instance.id}
            `);
            await tx.execute(sql`
              UPDATE business.workflow_tasks
                 SET workflow_node_id = NULL, updated_at = now()
               WHERE id = ${f.task.id}
            `);
          }),
        );
        const legacyScan = await run(f.tenantId, () => consistency.runScan());
        expect(
          has(
            legacyScan.warnings,
            "workflow.runtime.legacy-unpinned-instance",
            (d) => d["workflowInstanceId"] === f.instance.id,
          ),
        ).toBe(true);
        expect(
          has(
            legacyScan.warnings,
            "workflow.runtime.legacy-unpinned-task",
            (d) => d["workflowTaskId"] === f.task.id,
          ),
        ).toBe(true);
        expect(
          has(
            legacyScan.errors,
            "workflow.instance.pin-unresolvable",
            (d) => d["workflowInstanceId"] === f.instance.id,
          ),
        ).toBe(false);

        configService.set(
          "WORKFLOW_LEGACY_CONTRACT_CUTOFF_AT",
          "2000-01-01T00:00:00Z",
        );
        const cutoffScan = await run(f.tenantId, () => consistency.runScan());
        expect(
          has(
            cutoffScan.errors,
            "workflow.runtime.legacy-unpinned-instance",
            (d) => d["workflowInstanceId"] === f.instance.id,
          ),
        ).toBe(true);
        expect(
          has(
            cutoffScan.errors,
            "workflow.runtime.legacy-unpinned-task",
            (d) => d["workflowTaskId"] === f.task.id,
          ),
        ).toBe(true);
        configService.set(
          "WORKFLOW_LEGACY_CONTRACT_CUTOFF_AT",
          "2999-01-01T00:00:00Z",
        );

        await run(f.tenantId, () =>
          wfRepo.withTx(async (tx) => {
            await tx.execute(sql`
              DELETE FROM business.workflow_nodes
               WHERE tenant_id = ${f.tenantId} AND key = 'orphaned-node'
            `);
            await tx.execute(sql`
              UPDATE business.workflow_tasks
                 SET workflow_node_id = ${f.task.workflowNodeId}, updated_at = now()
               WHERE id = ${f.task.id}
            `);
            await tx.execute(sql`
              UPDATE business.workflow_instances i
                 SET current_node_id = t.workflow_node_id,
                     workflow_version_id = ${f.instance.workflowVersionId},
                     workflow_definition_id = ${f.instance.workflowDefinitionId},
                     updated_at = now()
                FROM business.workflow_tasks t
               WHERE i.id = ${f.instance.id} AND t.id = ${f.task.id}
            `);
            await tx.execute(sql`
              UPDATE business.leave_requests
                 SET status = 'cancelled', updated_at = now()
               WHERE id = ${uncoveredRequestId}
            `);
            await tx.execute(sql`
              UPDATE business.report_executions
                 SET status = 'failed', completed_at = now(), updated_at = now()
               WHERE id = ${staleExecutionId}
            `);
            await tx.execute(sql`
              UPDATE business.report_executions
                 SET status = 'failed', file_object_id = NULL, updated_at = now()
               WHERE id = ${linkageExecutionId}
            `);
            await tx.execute(sql`
              UPDATE business.report_definitions
                 SET status = 'draft', updated_at = now()
               WHERE tenant_id = ${f.tenantId} AND key LIKE ${`${reportKey}-%`}
            `);
          }),
        );
        await restorePublishedUnique();
        await restoreReportFileFk();

        await run(f.tenantId, () => consistency.runScan());
        const open = await run(f.tenantId, () =>
          consistencyRepo.withTx((tx) =>
            consistencyRepo.listFindingsPage(tx, {
              status: "open",
              limit: 200,
            }),
          ),
        );
        const stillOpen = (kind: string, detailKey: string, id: unknown) =>
          open.some(
            (row) =>
              row.kind === kind &&
              (row.detail as Record<string, unknown>)[detailKey] === id,
          );
        for (const [kind, key, id] of [
          [
            "workflow.definition.invariant",
            "workflowVersionId",
            f.instance.workflowVersionId,
          ],
          [
            "workflow.instance.pin-unresolvable",
            "workflowInstanceId",
            f.instance.id,
          ],
          [
            "workflow.runtime.legacy-unpinned-instance",
            "workflowInstanceId",
            f.instance.id,
          ],
          [
            "workflow.runtime.legacy-unpinned-task",
            "workflowTaskId",
            f.task.id,
          ],
          ["leave.request.binding-drift", "leaveRequestId", uncoveredRequestId],
          ["report.execution.stale", "reportExecutionId", staleExecutionId],
          [
            "report.execution.artifact-linkage",
            "reportExecutionId",
            linkageExecutionId,
          ],
        ] as const) {
          expect(stillOpen(kind, key, id)).toBe(false);
        }
        expect(
          open.some((row) => {
            if (row.kind !== "report.definition.invariant") return false;
            const key = (row.detail as Record<string, unknown>)["key"];
            return typeof key === "string" && key.startsWith(reportKey);
          }),
        ).toBe(false);
      } finally {
        await restorePublishedUnique().catch(() => {});
        await restoreReportFileFk().catch(() => {});
      }
    },
  );
});

describe("workflow review round — pin lifecycle, attribution, legacy payloads", () => {
  envIt(
    "archiving a used workflow leaves W2 clean while a genuinely unresolvable pin still journals",
    { timeout: TEST_TIMEOUT },
    async () => {
      const f = await fixture({ includeTimeoutBranch: false });
      const acting = actor(f.tenantId, {
        permissions: ["workflow:write", "workflow:publish"],
      });
      const definitionId = f.instance.workflowDefinitionId!;
      await run(f.tenantId, () => admin.unpublish(definitionId, acting, {}));
      await run(f.tenantId, () => admin.archive(definitionId, acting, {}));

      const archivedScan = await run(f.tenantId, () => consistency.runScan());
      expect(
        archivedScan.errors.some(
          (row) =>
            row.kind === "workflow.instance.pin-unresolvable" &&
            (row.detail as Record<string, unknown>)["workflowInstanceId"] ===
              f.instance.id,
        ),
      ).toBe(false);

      const danglingNodeId = randomUUID();
      await run(f.tenantId, () =>
        wfRepo.withTx(async (tx) => {
          await tx.execute(sql`
            UPDATE business.workflow_instances
               SET current_node_id = ${danglingNodeId}, updated_at = now()
             WHERE id = ${f.instance.id}
          `);
        }),
      );
      const brokenScan = await run(f.tenantId, () => consistency.runScan());
      expect(
        brokenScan.errors.some(
          (row) =>
            row.kind === "workflow.instance.pin-unresolvable" &&
            (row.detail as Record<string, unknown>)["workflowInstanceId"] ===
              f.instance.id,
        ),
      ).toBe(true);
    },
  );

  envIt(
    "an on-behalf trigger credits the initiating actor in the start audit and outbox, keeping requestedBy as subject metadata",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = randomUUID();
      await run(tenantId, () => seedActorPrincipalFixtures(authRepo));
      const submitter = await seedUser(tenantId);
      const beneficiaryUser = await seedUser(tenantId);
      const assigneeUser = await seedUser(tenantId);
      const assignee = await seedEmployee(tenantId, {
        userId: assigneeUser.id,
      });
      const subject = await seedEmployee(tenantId, {
        userId: beneficiaryUser.id,
      });
      const subjectId = randomUUID();
      stubEmployees.set(subjectId, {
        subjectEmployeeId: subject.id,
        assigneeEmployeeId: assignee.id,
      });
      const minted = await run(tenantId, () =>
        wfRepo.withTx(async (tx) => {
          await insertSlaGraph(
            tx,
            tenantId,
            assignee.id,
            "next-approver",
            false,
          );
          const triggered = await core.trigger(tx, {
            eventType: "leave.requested",
            delivery: "transactional",
            eventId: randomUUID(),
            payload: { requestId: subjectId },
            type: WORKFLOW_TYPE,
            subjectType: SUBJECT_TYPE,
            requestedBy: beneficiaryUser.id,
            createdBy: submitter.id,
          });
          return { instance: triggered.instance };
        }),
      );
      const auditRows = await ownerQuery<{
        actor: string | null;
        actorType: string;
      }>(
        tenantId,
        `SELECT actor_id::text AS actor, actor_type AS "actorType"
           FROM business.audit_logs
          WHERE action = 'workflow.instance.started' AND entity_id = $1`,
        [minted.instance.id],
      );
      expect(auditRows).toHaveLength(1);
      expect(auditRows[0]!.actor).toBe(submitter.id);
      expect(auditRows[0]!.actorType).toBe("user");

      const started = await eventsOf(tenantId, "workflow.instance.started");
      expect(started).toHaveLength(1);
      const payload = started[0]!.payload as Record<string, unknown>;
      expect(payload["actorId"]).toBe(submitter.id);
      expect(payload["requestedBy"]).toBe(beneficiaryUser.id);
    },
  );

  envIt(
    "legacy decide carries the backfilled node id and legacy cancel carries the subject employee id in outbox payloads",
    { timeout: TEST_TIMEOUT },
    async () => {
      const tenantId = randomUUID();
      await run(tenantId, () => seedActorPrincipalFixtures(authRepo));
      const assigneeUser = await seedUser(tenantId);
      const assignee = await seedEmployee(tenantId, {
        userId: assigneeUser.id,
      });
      const subject = await seedEmployee(tenantId);
      const subject2 = await seedEmployee(tenantId);
      const subjectId = randomUUID();
      const subjectId2 = randomUUID();
      stubEmployees.set(subjectId, {
        subjectEmployeeId: subject.id,
        assigneeEmployeeId: assignee.id,
      });
      stubEmployees.set(subjectId2, {
        subjectEmployeeId: subject2.id,
        assigneeEmployeeId: assignee.id,
      });
      const minted = await run(tenantId, () =>
        wfRepo.withTx(async (tx) => {
          await ensureBuiltInWorkflowGraph(tx, tenantId);
          const pair = async (requestId: string) => {
            const triggered = await core.trigger(tx, {
              eventType: "leave.requested",
              delivery: "transactional",
              eventId: randomUUID(),
              payload: { requestId },
              type: WORKFLOW_TYPE,
              subjectType: SUBJECT_TYPE,
              requestedBy: null,
              createdBy: null,
            });
            if (triggered.waitTask === undefined) {
              throw new Error("legacy fixture minted no approval task");
            }
            return { instance: triggered.instance, task: triggered.waitTask };
          };
          return {
            first: await pair(subjectId),
            second: await pair(subjectId2),
          };
        }),
      );
      await run(tenantId, () =>
        wfRepo.withTx(async (tx) => {
          for (const row of [minted.first, minted.second]) {
            await tx.execute(sql`
              UPDATE business.workflow_instances
                 SET workflow_definition_id = NULL,
                     workflow_version_id = NULL,
                     current_node_id = NULL,
                     context = '{}'::jsonb,
                     updated_at = now()
               WHERE id = ${row.instance.id}
            `);
            await tx.execute(sql`
              UPDATE business.workflow_tasks
                 SET workflow_node_id = NULL, updated_at = now()
               WHERE id = ${row.task.id}
            `);
          }
        }),
      );

      await run(tenantId, () =>
        wfRepo.withTx((tx) =>
          core.decide(tx, minted.first.task.id, {
            decision: "approved",
            actor: actor(tenantId, { userId: assigneeUser.id }),
          }),
        ),
      );
      const convergedTask = await run(tenantId, () =>
        wfRepo.withTx((tx) =>
          wfRepo.findWorkflowTaskById(tx, minted.first.task.id),
        ),
      );
      expect(convergedTask?.workflowNodeId).not.toBeNull();
      const decided = (
        await eventsOf(tenantId, "workflow.task.decided")
      ).filter(
        (event) =>
          (event.payload as Record<string, unknown>)["workflowTaskId"] ===
          minted.first.task.id,
      );
      expect(decided).toHaveLength(1);
      expect(
        (decided[0]!.payload as Record<string, unknown>)["workflowNodeId"],
      ).toBe(convergedTask?.workflowNodeId);

      const cancelling = actor(tenantId, { userId: assigneeUser.id });
      await run(tenantId, () =>
        wfRepo.withTx((tx) =>
          core.cancel(tx, minted.second.instance.id, cancelling, {}),
        ),
      );
      const cancelled = (
        await eventsOf(tenantId, "workflow.instance.cancelled")
      ).filter(
        (event) =>
          (event.payload as Record<string, unknown>)["workflowInstanceId"] ===
          minted.second.instance.id,
      );
      expect(cancelled).toHaveLength(1);
      expect(
        (cancelled[0]!.payload as Record<string, unknown>)["employeeId"],
      ).toBe(subject2.id);
    },
  );
});
