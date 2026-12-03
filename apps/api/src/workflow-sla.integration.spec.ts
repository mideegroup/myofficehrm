import "reflect-metadata";

import { randomUUID } from "node:crypto";

import type { INestApplicationContext } from "@nestjs/common";
import { Global, Module } from "@nestjs/common";
import { NestFactory } from "@nestjs/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";

import {
  insertWorkflowDefinition,
  insertWorkflowNode,
  insertWorkflowTransition,
  insertWorkflowVersion,
  updateWorkflowNodeConfig,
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
import { JobRunnerService } from "./shared/jobs/job-runner.service.js";
import { specTenantDirectory } from "./shared/jobs/spec-tenant-directory.js";
import { TenantContext } from "./shared/tenancy/tenant-context.js";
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
  !!process.env.BUSINESS_DATABASE_URL && !!process.env.CATALOG_DATABASE_URL;
const envIt = DB ? it : it.skip;
const TEST_TIMEOUT = 90_000;
const jobTenant = randomUUID();
const directoryProvider = specTenantDirectory([
  {
    id: jobTenant as TenantId,
    slug: "spec-workflow-sla",
    name: "Spec Workflow SLA",
    status: "active",
  },
]);

let app: INestApplicationContext;
let context: TenantContext;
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
    imports: [SharedModule, PlatformModule, HrmModule, SpecCryptoModule],
    providers: [JobRunnerService, directoryProvider, JobConsumersService],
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

function grant(
  keys: readonly string[],
  bounds: Partial<ScopedGrant> = {},
): ScopedGrant {
  return {
    roleKey: "spec",
    keys: new Set(keys),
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
    userId: (extra.userId ?? randomUUID()) as UserId,
    sessionId: randomUUID() as SessionId,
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
      passwordHash: "spec-not-a-login",
      displayName: "Workflow SLA Spec User",
      status: "active",
      emailVerifiedAt: new Date(),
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
  process.env.AUTH_TOTP_ENCRYPTION_KEY ??= "ab".repeat(32);
  process.env.KMS_MASTER_KEY ??= "cd".repeat(32);
  process.env.JOBS_MAX_ATTEMPTS = "2";
  process.env.WORKFLOW_SLA_BATCH = "1";
  process.env.CONSISTENCY_SCAN_PAGE = "1";
  app = await bootContext();
  context = app.get(TenantContext);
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
  core.registerSubject(SPEC_BINDING);
});

afterAll(async () => {
  if (!DB) return;
  core.clearSubjects();
  stubEmployees.clear();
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
});
