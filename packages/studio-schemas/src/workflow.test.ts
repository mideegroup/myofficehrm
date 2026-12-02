import { describe, expect, it } from "vitest";

import {
  decodeDef,
  migrateDef,
  SCHEMA_VERSION_BELOW_FLOOR,
  SCHEMA_VERSION_UNSUPPORTED,
  SCHEMA_VERSIONS,
} from "./versions.js";
import {
  workflowDefinitionContentSchema,
  workflowNodeSchema,
  workflowVersionSchema,
  type WorkflowDefinitionContent,
} from "./workflow-definitions.js";
import {
  LEAVE_REQUEST_CONDITION_FACTS,
  LEAVE_REQUEST_WORKFLOW_SUBJECT,
  WORKFLOW_SUBJECT_REGISTRY,
  type WorkflowValidationRegistry,
} from "./workflow-registry.js";
import {
  validateWorkflowDefinitionContent,
  type WorkflowValidationIssue,
} from "./workflow-validator.js";

const tenantId = "123e4567-e89b-42d3-a456-426614174001";
const versionId = "123e4567-e89b-42d3-a456-426614174002";
const definitionId = "123e4567-e89b-42d3-a456-426614174003";
const nodeId = "123e4567-e89b-42d3-a456-426614174004";
const employeeId = "123e4567-e89b-42d3-a456-426614174005";
const now = "2026-01-31T00:00:00Z";
const audit = { createdAt: now, updatedAt: now };

function validContent(): WorkflowDefinitionContent {
  return workflowDefinitionContentSchema.parse({
    definition: {
      name: "Leave request",
      description: "Canonical leave approval",
      type: "leave.request",
      subjectType: "leaveRequest",
    },
    nodes: [
      {
        key: "start",
        type: "trigger",
        config: { eventType: "leave.requested", delivery: "transactional" },
      },
      {
        key: "amount-check",
        type: "condition",
        config: { path: "amount", op: "gte", value: 1 },
      },
      {
        key: "notify-path",
        type: "notification",
        config: {
          templateKey: "workflow.generic",
          recipients: [{ type: "requester" }],
        },
      },
      {
        key: "manager-approval",
        type: "approval",
        config: {
          assignee: { type: "subject-manager" },
          sla: { afterHours: 24 },
        },
      },
      {
        key: "apply-approval",
        type: "update-field",
        config: { target: "leave.request.apply-approval", value: null },
      },
      {
        key: "approved",
        type: "complete",
        config: { outcome: "approved" },
      },
      {
        key: "rejected",
        type: "reject",
        config: { reason: "Rejected through workflow" },
      },
      { key: "timeout-stamp", type: "timeout", config: {} },
      {
        key: "timeout-notice",
        type: "notification",
        config: {
          templateKey: "workflow.generic",
          recipients: [{ type: "assignee" }],
        },
      },
      {
        key: "escalate-delegates",
        type: "escalate",
        config: { target: "delegation" },
      },
    ],
    transitions: [
      { fromKey: "start", toKey: "amount-check", outcome: "always" },
      { fromKey: "amount-check", toKey: "manager-approval", outcome: "true" },
      { fromKey: "amount-check", toKey: "notify-path", outcome: "false" },
      { fromKey: "notify-path", toKey: "manager-approval", outcome: "always" },
      {
        fromKey: "manager-approval",
        toKey: "apply-approval",
        outcome: "approved",
      },
      { fromKey: "apply-approval", toKey: "approved", outcome: "always" },
      { fromKey: "manager-approval", toKey: "rejected", outcome: "rejected" },
      {
        fromKey: "manager-approval",
        toKey: "timeout-stamp",
        outcome: "timeout",
      },
      { fromKey: "timeout-stamp", toKey: "timeout-notice", outcome: "always" },
      {
        fromKey: "timeout-notice",
        toKey: "escalate-delegates",
        outcome: "always",
      },
    ],
  });
}

type MutableContent = {
  definition: Record<string, unknown>;
  nodes: Array<Record<string, unknown>>;
  transitions: Array<Record<string, unknown>>;
};

function mutableValidContent(): MutableContent {
  return JSON.parse(JSON.stringify(validContent())) as MutableContent;
}

function registry(
  overrides: Partial<WorkflowValidationRegistry> = {},
): WorkflowValidationRegistry {
  return {
    subjects: WORKFLOW_SUBJECT_REGISTRY,
    permissionKeys: ["leave:approve", "employee:write"],
    notificationTemplateKeys: ["workflow.generic"],
    liveEmployeeIds: [employeeId],
    ...overrides,
  };
}

function validate(content: unknown, reg = registry()) {
  return validateWorkflowDefinitionContent(content, reg);
}

function codes(issues: readonly WorkflowValidationIssue[]): string[] {
  return issues.map((entry) => entry.code);
}

function node(content: MutableContent, key: string): Record<string, unknown> {
  const found = content.nodes.find((candidate) => candidate["key"] === key);
  if (found === undefined) throw new Error(`missing fixture node ${key}`);
  return found;
}

describe("workflow definition grammar", () => {
  it("accepts a valid graph with a rejoining conditional diamond and a bounded SLA branch", () => {
    const result = validate(validContent());
    expect(result.value).toBeDefined();
    expect(result.issues).toEqual([]);
    expect(LEAVE_REQUEST_WORKFLOW_SUBJECT.type).toBe("leave.request");
    expect(Object.keys(LEAVE_REQUEST_CONDITION_FACTS)).toEqual([
      "subjectEmployeeId",
      "requesterUserId",
      "leaveTypeId",
      "leaveTypeCode",
      "leaveTypeUnit",
      "unit",
      "amount",
      "hours",
      "startDate",
      "endDate",
      "startHalf",
      "endHalf",
      "requiresAttachment",
      "hasAttachment",
      "managerEmployeeId",
    ]);
    expect(LEAVE_REQUEST_CONDITION_FACTS).not.toHaveProperty("reason");
  });

  it("keeps the export/import envelope versions explicit and migrates through the shared kind machinery", () => {
    const content = validContent();
    const bundleEntry = {
      kind: "workflow",
      key: "leave-request",
      version: 7,
      schemaVersion: SCHEMA_VERSIONS.workflow,
      publishedAt: now,
      content,
    };
    expect(bundleEntry.version).not.toBe(bundleEntry.schemaVersion);
    expect(migrateDef("workflow", content, bundleEntry.schemaVersion)).toBe(
      content,
    );
    expect(validate(bundleEntry.content).issues).toEqual([]);
    expect(JSON.stringify(bundleEntry.content)).not.toContain("tenantId");
  });

  it("rejects unknown node types as parse errors with node-mapped diagnostics", () => {
    const content = mutableValidContent();
    content.nodes[0] = { ...content.nodes[0], type: "javascript" };
    const result = validate(content);
    expect(result.value).toBeUndefined();
    const issue = result.issues.find(
      (entry) => entry.code === "unknown-node-type",
    );
    expect(issue).toBeDefined();
    expect(issue?.path.join(".")).toContain("nodes.0.type");
  });

  it("rejects executable/unknown config keys instead of tolerating payload smuggling", () => {
    const content = mutableValidContent();
    content.nodes[0] = {
      ...content.nodes[0],
      config: {
        ...(content.nodes[0]?.["config"] as Record<string, unknown>),
        script: "alert(1)",
      },
    };
    const result = validate(content);
    expect(result.value).toBeUndefined();
    expect(codes(result.issues)).toContain("bad-value-type");
  });

  it("rejects malformed terminal configs and unknown transition outcomes as grammar errors", () => {
    const missingReason = mutableValidContent();
    node(missingReason, "rejected")["config"] = {};
    expect(validate(missingReason).value).toBeUndefined();

    const unknownOutcome = mutableValidContent();
    unknownOutcome.transitions[0] = {
      ...unknownOutcome.transitions[0],
      outcome: "branch",
    };
    const result = validate(unknownOutcome);
    expect(result.value).toBeUndefined();
    expect(codes(result.issues)).toContain("unknown-outcome");
  });

  it("rejects terminal outgoing edges and outcomes outside a node's vocabulary", () => {
    const terminal = mutableValidContent();
    terminal.transitions.push({
      fromKey: "approved",
      toKey: "rejected",
      outcome: "always",
    });
    expect(codes(validate(terminal).issues)).toContain("terminal-node-outcome");

    const unexpected = mutableValidContent();
    unexpected.transitions.push({
      fromKey: "start",
      toKey: "rejected",
      outcome: "true",
    });
    expect(codes(validate(unexpected).issues)).toContain("unexpected-outcome");
  });

  it("rejects out-of-vocabulary condition operators", () => {
    const content = mutableValidContent();
    node(content, "amount-check")["config"] = {
      path: "amount",
      op: "matches",
      value: ".*",
    };
    const result = validate(content);
    expect(result.value).toBeUndefined();
    expect(codes(result.issues)).toContain("bad-operator");
  });

  it("rejects arbitrary subject paths and sensitive facts outside the registry projection", () => {
    for (const path of ["reason", "employee.reason", "manager.notes"]) {
      const content = mutableValidContent();
      node(content, "amount-check")["config"] = { path, op: "eq", value: "x" };
      const result = validate(content);
      expect(result.value).toBeDefined();
      const issue = result.issues.find(
        (entry) => entry.code === "unresolved-fact",
      );
      expect(issue, path).toBeDefined();
      expect(issue?.path.join(".")).toContain("path");
    }
  });

  it("rejects mistyped predicate literals and invalid operator/type combinations", () => {
    const content = mutableValidContent();
    node(content, "amount-check")["config"] = {
      path: "amount",
      op: "gte",
      value: "3",
    };
    expect(codes(validate(content).issues)).toContain("bad-value-type");

    const wrongOperator = mutableValidContent();
    node(wrongOperator, "amount-check")["config"] = {
      path: "amount",
      op: "contains",
      value: "3",
    };
    expect(codes(validate(wrongOperator).issues)).toContain("bad-operator");
  });

  it("enforces the bounded predicate algebra at depth 3 and 12 leaves", () => {
    const deep = mutableValidContent();
    let condition: Record<string, unknown> = {
      path: "amount",
      op: "eq",
      value: 1,
    };
    for (let index = 0; index < 4; index += 1) condition = { not: condition };
    node(deep, "amount-check")["config"] = condition;
    expect(codes(validate(deep).issues)).toContain("depth-limit");

    const wide = mutableValidContent();
    node(wide, "amount-check")["config"] = {
      all: Array.from({ length: 13 }, () => ({
        path: "amount",
        op: "eq",
        value: 1,
      })),
    };
    expect(codes(validate(wide).issues)).toContain("leaf-limit");
  });

  it("detects main-graph cycles", () => {
    const content = mutableValidContent();
    const edge = content.transitions.find(
      (transition) =>
        transition["fromKey"] === "apply-approval" &&
        transition["outcome"] === "always",
    );
    if (edge === undefined) throw new Error("missing fixture edge");
    edge["toKey"] = "amount-check";
    expect(codes(validate(content).issues)).toContain("graph-cycle");
  });

  it("distinguishes fan-out from legal rejoining branches", () => {
    expect(validate(validContent()).issues).toEqual([]);

    const content = mutableValidContent();
    content.transitions.push({
      fromKey: "amount-check",
      toKey: "notify-path",
      outcome: "true",
    });
    const result = validate(content);
    expect(codes(result.issues)).toContain("duplicate-outcome");
    expect(codes(result.issues)).toContain("parallel-path");
  });

  it("requires the exact per-node transition outcomes", () => {
    const content = mutableValidContent();
    content.transitions = content.transitions.filter(
      (transition) =>
        !(
          transition["fromKey"] === "manager-approval" &&
          transition["outcome"] === "rejected"
        ),
    );
    const result = validate(content);
    expect(codes(result.issues)).toContain("missing-outcome");
    expect(
      result.issues.find((entry) => entry.code === "missing-outcome")?.path,
    ).toEqual(["nodes", "manager-approval"]);
  });

  it("names duplicate nodes, dangling endpoints, and non-terminal dead ends", () => {
    const duplicate = mutableValidContent();
    duplicate.nodes.push({
      key: "approved",
      type: "complete",
      config: { outcome: "approved" },
    });
    expect(codes(validate(duplicate).issues)).toContain("duplicate-node-key");

    const dangling = mutableValidContent();
    const first = dangling.transitions[0];
    if (first === undefined) throw new Error("missing fixture transition");
    first["toKey"] = "missing-node";
    expect(codes(validate(dangling).issues)).toContain("unresolved-node");

    const deadEnd = mutableValidContent();
    deadEnd.transitions = deadEnd.transitions.filter(
      (transition) =>
        !(
          transition["fromKey"] === "apply-approval" &&
          transition["toKey"] === "approved"
        ),
    );
    expect(codes(validate(deadEnd).issues)).toContain("missing-terminal-path");
  });

  it("rejects SLA nodes outside branches and repeated escalation nodes", () => {
    const outside = mutableValidContent();
    outside.nodes.push({ key: "orphan-timeout", type: "timeout", config: {} });
    expect(codes(validate(outside).issues)).toContain(
      "sla-node-outside-branch",
    );

    const repeated = mutableValidContent();
    repeated.nodes.push({
      key: "second-escalate",
      type: "escalate",
      config: { target: "next-approver" },
    });
    repeated.transitions.push({
      fromKey: "escalate-delegates",
      toKey: "second-escalate",
      outcome: "always",
    });
    expect(codes(validate(repeated).issues)).toEqual(
      expect.arrayContaining([
        "sla-branch-node-limit",
        "sla-multiple-escalate",
      ]),
    );
  });

  it("enforces the subject registry's approver/recipient source projection", () => {
    const narrowed = {
      ...LEAVE_REQUEST_WORKFLOW_SUBJECT,
      recipientSources: ["requester"] as const,
    };
    const result = validate(validContent(), registry({ subjects: [narrowed] }));
    expect(codes(result.issues)).toContain("unresolved-recipient-source");
  });

  it("rejects unreachable nodes and missing terminals", () => {
    const unreachable = mutableValidContent();
    unreachable.nodes.push({
      key: "orphan",
      type: "complete",
      config: { outcome: "completed" },
    });
    expect(codes(validate(unreachable).issues)).toContain("unreachable-node");

    const missing = mutableValidContent();
    missing.nodes = missing.nodes.filter(
      (candidate) =>
        candidate["type"] !== "complete" && candidate["type"] !== "reject",
    );
    expect(codes(validate(missing).issues)).toContain("missing-terminal");
  });

  it("enforces exactly one trigger", () => {
    const missing = mutableValidContent();
    missing.nodes = missing.nodes.filter(
      (candidate) => candidate["type"] !== "trigger",
    );
    expect(codes(validate(missing).issues)).toContain("missing-trigger");

    const multiple = mutableValidContent();
    multiple.nodes.push({
      key: "second-trigger",
      type: "trigger",
      config: { eventType: "leave.requested", delivery: "transactional" },
    });
    multiple.transitions.push({
      fromKey: "second-trigger",
      toKey: "amount-check",
      outcome: "always",
    });
    expect(codes(validate(multiple).issues)).toContain("multiple-triggers");
  });

  it("fails closed on unresolved registry members and unpermitted transactional declarations", () => {
    const content = mutableValidContent();
    node(content, "start")["config"] = {
      eventType: "invented.event",
      delivery: "outbox",
    };
    node(content, "manager-approval")["config"] = {
      assignee: { type: "permission", permission: "invented:permission" },
    };
    node(content, "notify-path")["config"] = {
      templateKey: "invented.template",
      recipients: [
        {
          type: "employee",
          employeeId: "123e4567-e89b-42d3-a456-426614174099",
        },
      ],
    };
    node(content, "apply-approval")["config"] = {
      target: "invented.target",
      value: null,
    };
    expect(codes(validate(content).issues)).toEqual(
      expect.arrayContaining([
        "unresolved-event-type",
        "unresolved-permission-key",
        "unresolved-notification-template",
        "unresolved-employee",
        "unresolved-update-target",
      ]),
    );

    const delivery = mutableValidContent();
    node(delivery, "start")["config"] = {
      eventType: "leave.requested",
      delivery: "outbox",
    };
    expect(codes(validate(delivery).issues)).toContain(
      "delivery-not-permitted",
    );
  });

  it("accepts registered employee/permission sources and rejects unavailable ones", () => {
    const content = mutableValidContent();
    node(content, "manager-approval")["config"] = {
      assignee: { type: "employee", employeeId },
    };
    expect(validate(content).issues).toEqual([]);

    node(content, "manager-approval")["config"] = {
      assignee: { type: "permission", permission: "leave:approve" },
    };
    expect(validate(content).issues).toEqual([]);

    const withoutEmployees = validate(
      content,
      registry({ liveEmployeeIds: [] }),
    );
    expect(codes(withoutEmployees.issues)).not.toContain("unresolved-employee");

    const employee = mutableValidContent();
    node(employee, "manager-approval")["config"] = {
      assignee: { type: "employee", employeeId },
    };
    expect(
      codes(validate(employee, registry({ liveEmployeeIds: [] })).issues),
    ).toContain("unresolved-employee");
  });

  it("validates update-target literals against the registered value schema", () => {
    const content = mutableValidContent();
    node(content, "apply-approval")["config"] = {
      target: "leave.request.apply-approval",
      value: { sql: "update leave_requests" },
    };
    expect(codes(validate(content).issues)).toContain("bad-value-type");
  });

  it("rejects SLA branches that rejoin the main path", () => {
    const content = mutableValidContent();
    content.transitions.push({
      fromKey: "escalate-delegates",
      toKey: "approved",
      outcome: "always",
    });
    expect(codes(validate(content).issues)).toContain("sla-branch-rejoin");
  });

  it("rejects wrong node types inside SLA branches", () => {
    const content = mutableValidContent();
    const wrong = node(content, "timeout-notice");
    wrong["type"] = "update-field";
    wrong["config"] = { target: "leave.request.apply-approval", value: null };
    expect(codes(validate(content).issues)).toContain("sla-branch-node-type");
  });

  it("rejects oversized SLA branches and multiple timeout nodes", () => {
    const content = mutableValidContent();
    content.nodes.push({ key: "second-timeout", type: "timeout", config: {} });
    content.transitions.push({
      fromKey: "escalate-delegates",
      toKey: "second-timeout",
      outcome: "always",
    });
    const result = validate(content);
    expect(codes(result.issues)).toEqual(
      expect.arrayContaining(["sla-branch-node-limit", "sla-multiple-timeout"]),
    );
  });

  it("rejects cycles inside SLA branches", () => {
    const content = mutableValidContent();
    const edge = content.transitions.find(
      (transition) => transition["fromKey"] === "timeout-notice",
    );
    if (edge === undefined) throw new Error("missing SLA fixture edge");
    edge["toKey"] = "timeout-stamp";
    expect(codes(validate(content).issues)).toContain("sla-branch-cycle");
  });

  it("rejects timeout and escalate nodes on the main path", () => {
    const content = mutableValidContent();
    content.transitions.push({
      fromKey: "notify-path",
      toKey: "timeout-stamp",
      outcome: "always",
    });
    expect(codes(validate(content).issues)).toContain("sla-node-on-main-path");
  });

  it("requires an approval node on every terminal main path for approval-required subjects", () => {
    const automation = {
      definition: validContent().definition,
      nodes: [
        {
          key: "start",
          type: "trigger",
          config: { eventType: "leave.requested", delivery: "transactional" },
        },
        { key: "done", type: "complete", config: { outcome: "completed" } },
      ],
      transitions: [{ fromKey: "start", toKey: "done", outcome: "always" }],
    };
    expect(codes(validate(automation).issues)).toContain(
      "missing-required-approval",
    );

    const optionalSubject = {
      ...LEAVE_REQUEST_WORKFLOW_SUBJECT,
      approvalRequired: false,
    };
    expect(
      validate(automation, registry({ subjects: [optionalSubject] })).issues,
    ).toEqual([]);
  });

  it("rejects approved terminal outcomes in graphs with no approval node", () => {
    const automation = {
      definition: validContent().definition,
      nodes: [
        {
          key: "start",
          type: "trigger",
          config: { eventType: "leave.requested", delivery: "transactional" },
        },
        { key: "done", type: "complete", config: { outcome: "approved" } },
      ],
      transitions: [{ fromKey: "start", toKey: "done", outcome: "always" }],
    };
    expect(codes(validate(automation).issues)).toContain(
      "approval-outcome-without-approval",
    );
  });

  it("rejects subject/type pairs outside the registry", () => {
    const content = mutableValidContent();
    content.definition["subjectType"] = "inventedSubject";
    expect(codes(validate(content).issues)).toContain(
      "unresolved-subject-type",
    );

    const wrongType = mutableValidContent();
    wrongType.definition["type"] = "invented.type";
    expect(codes(validate(wrongType).issues)).toContain(
      "unresolved-workflow-type",
    );
  });
});

describe("workflow schemaVersion machinery", () => {
  const versionRow = {
    tenantId,
    id: versionId,
    workflowDefinitionId: definitionId,
    version: 3,
    schemaVersion: 1,
    status: "published",
    publishedAt: now,
    ...audit,
  } as const;

  it("decodes the workflow version row at the v1 floor", () => {
    expect(workflowVersionSchema.parse(versionRow)).toEqual(versionRow);
    expect(decodeDef("workflow", 1, versionRow)).toEqual(versionRow);
    expect(migrateDef("workflow", versionRow, 1)).toBe(versionRow);
  });

  it("never parses a runtime-shaped row as a definition", () => {
    const runtimeInstance = {
      tenantId,
      id: versionId,
      type: "leave.request",
      workflowDefinitionId: definitionId,
      workflowVersionId: versionId,
      subjectType: "leaveRequest",
      subjectId: employeeId,
      status: "pending",
      context: {},
      createdAt: now,
      updatedAt: now,
    };
    expect(() => decodeDef("workflow", 1, runtimeInstance)).toThrow();
    expect(() =>
      decodeDef("workflow", 1, { ...runtimeInstance, schemaVersion: 1 }),
    ).toThrow();
  });

  it("rejects newer-than-current and below-floor versions honestly", () => {
    try {
      decodeDef("workflow", 2, versionRow);
      expect.unreachable();
    } catch (error) {
      expect((error as { code?: string }).code).toBe(
        SCHEMA_VERSION_UNSUPPORTED,
      );
    }
    try {
      migrateDef("workflow", versionRow, 0);
      expect.unreachable();
    } catch (error) {
      expect((error as { code?: string }).code).toBe(
        SCHEMA_VERSION_BELOW_FLOOR,
      );
    }
    expect(() => decodeDef("workflow", 0, versionRow)).toThrow(
      /below the readable floor/,
    );
  });

  it("validates row node configs through the same closed per-node grammars", () => {
    const row = {
      tenantId,
      id: nodeId,
      workflowVersionId: versionId,
      key: "start",
      type: "trigger",
      config: { eventType: "leave.requested", delivery: "transactional" },
      schemaVersion: 1,
      ...audit,
    } as const;
    expect(workflowNodeSchema.parse(row)).toEqual(row);
    expect(
      workflowNodeSchema.safeParse({
        ...row,
        config: {
          eventType: "leave.requested",
          delivery: "transactional",
          sql: "select 1",
        },
      }).success,
    ).toBe(false);
  });
});
