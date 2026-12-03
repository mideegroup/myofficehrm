import type {
  WorkflowInstanceRow,
  WorkflowTaskRow,
  WorkflowTaskWithInstance,
} from "./workflow.repository.js";
import { describe, expect, it, vi } from "vitest";

import type { AuthPrincipal } from "../auth/principal.js";
import type { AuditWriter } from "../audit/audit-writer.js";
import type { ConsistencyRepository } from "../consistency/consistency.repository.js";
import type { EmployeeRepository } from "../employee/employee.repository.js";
import type { EmployeeRowsetRepository } from "../employee/rowset.repository.js";
import type { OutboxService } from "../outbox/outbox.service.js";
import type { ScopeResolver } from "../auth/scope-resolver.js";
import type { TenantContext } from "../tenancy/tenant-context.js";
import {
  WorkflowCoreService,
  type WorkflowSubjectBinding,
} from "./workflow-core.service.js";
import type { WorkflowRepository } from "./workflow.repository.js";

const actor = {
  userId: "user-1",
  permissions: new Set<string>(),
  roles: new Set<string>(),
  scope: { grants: [] },
} as unknown as AuthPrincipal;

function row(
  id: string,
  kind: "approval" | "create-task",
  subjectType: string,
): WorkflowTaskWithInstance {
  const createdAt = new Date("2026-01-01T00:00:00.000Z");
  return {
    task: {
      id,
      workflowInstanceId: `instance-${id}`,
      workflowNodeId: `node-${id}`,
      sequence: 1,
      kind,
      assigneeEmployeeId: "employee-1",
      status: "pending",
      escalationTarget: null,
      escalatedToEmployeeId: null,
      reminderDueAt: null,
      timeoutDueAt: null,
      reminderSentAt: null,
      timeoutAt: null,
      decidedBy: null,
      decidedAt: null,
      comment: null,
      completedBy: null,
      completedAt: null,
      decisionIdempotencyKey: null,
      createdAt,
      updatedAt: createdAt,
      createdBy: null,
      deletedAt: null,
      purgedAt: null,
    } as unknown as WorkflowTaskRow,
    instance: {
      id: `instance-${id}`,
      type: `${subjectType}.type`,
      subjectType,
      subjectId: `subject-${id}`,
      status: "pending",
      requestedBy: null,
      workflowDefinitionId: null,
      workflowVersionId: null,
      currentNodeId: null,
      context: null,
      createdAt,
      updatedAt: createdAt,
      createdBy: null,
      deletedAt: null,
      purgedAt: null,
    } as unknown as WorkflowInstanceRow,
  };
}

function binding(
  subjectType: string,
  delegationScope: "leaveApprovals" | "attendanceApprovals",
): WorkflowSubjectBinding {
  return {
    subjectType,
    type: `${subjectType}.type`,
    overridePermission: `${subjectType}:approve`,
    delegationScope,
    readPermission: `${subjectType}:read`,
    approvalRequired: true,
    deliveries: ["transactional"],
    events: [],
    projectConditionFacts: async () => ({}),
    updateTargets: {},
    resolveSubjectEmployeeId: async () => "employee-subject",
    resolveAssigneeEmployeeId: async () => "employee-1",
    resolveSubjectSummary: async (_tx, subjectId) => ({
      id: subjectId,
      projectionFor: subjectType,
    }),
  };
}

describe("WorkflowCoreService listDecideableTasks", () => {
  it("renders every approval subject through registry summaries while excluding create-task work", async () => {
    const approvalA = row("approval-a", "approval", "leaveRequest");
    const approvalB = row("approval-b", "approval", "attendanceCorrection");
    const operational = row("operational-c", "create-task", "leaveRequest");
    const repo = {
      withTx: vi.fn((work: (tx: object) => Promise<unknown>) => work({})),
      listPendingWorkflowTasksByDirectAuthority: vi.fn(async () => [
        approvalA,
        approvalB,
        operational,
      ]),
      listPendingWorkflowTasks: vi.fn(async () => []),
    } as unknown as WorkflowRepository;
    const scope = {
      resolve: vi.fn(async () => ({ ownEmployeeId: "employee-1" })),
    } as unknown as ScopeResolver;
    const rowset = {
      listDelegatorsCoveredBy: vi.fn(async () => []),
    } as unknown as EmployeeRowsetRepository;
    const core = new WorkflowCoreService(
      repo,
      {} as EmployeeRepository,
      rowset,
      scope,
      {} as AuditWriter,
      {} as ConsistencyRepository,
      { require: () => ({ tenantId: "tenant-1" }) } as TenantContext,
      {} as OutboxService,
    );
    core.registerSubject(binding("leaveRequest", "leaveApprovals"));
    core.registerSubject(
      binding("attendanceCorrection", "attendanceApprovals"),
    );

    const inbox = await core.listDecideableTasks(actor);

    expect(inbox.map((item) => item.task.id)).toEqual([
      "approval-a",
      "approval-b",
    ]);
    expect(inbox.map((item) => item.subject)).toEqual([
      { id: "subject-approval-a", projectionFor: "leaveRequest" },
      { id: "subject-approval-b", projectionFor: "attendanceCorrection" },
    ]);
    expect(inbox.some((item) => item.task.kind === "create-task")).toBe(false);
  });
});
