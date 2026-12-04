import type { z } from "zod";

import {
  validateWorkflowConditionLiteral,
  type WorkflowCondition,
  type WorkflowConditionLeaf,
  type WorkflowFactDefinition,
} from "./workflow-conditions.js";
import {
  workflowDefinitionContentSchema,
  type WorkflowAssignee,
  type WorkflowDefinitionContent,
  type WorkflowDefinitionMetadata,
  type WorkflowGraphNode,
  type WorkflowGraphTransition,
  type WorkflowNodeType,
  type WorkflowRecipient,
  type WorkflowTransitionOutcome,
} from "./workflow-definitions.js";
import type {
  WorkflowSubjectRegistration,
  WorkflowValidationRegistry,
} from "./workflow-registry.js";

export type WorkflowValidationIssue = {
  code: string;
  message: string;
  path: readonly (string | number)[];
};

export const WORKFLOW_VALIDATION_ERROR_CODES = [
  "unknown-node-type",
  "unknown-outcome",
  "bad-operator",
  "bad-value-type",
  "depth-limit",
  "leaf-limit",
  "duplicate-node-key",
  "duplicate-outcome",
  "missing-outcome",
  "unexpected-outcome",
  "terminal-node-outcome",
  "missing-trigger",
  "multiple-triggers",
  "missing-terminal",
  "unreachable-node",
  "graph-cycle",
  "missing-terminal-path",
  "parallel-path",
  "sla-node-on-main-path",
  "sla-node-outside-branch",
  "sla-branch-node-limit",
  "sla-branch-node-type",
  "sla-branch-cycle",
  "sla-branch-rejoin",
  "sla-multiple-timeout",
  "sla-multiple-escalate",
  "unresolved-node",
  "unresolved-subject-type",
  "unresolved-workflow-type",
  "unresolved-event-type",
  "delivery-not-permitted",
  "unresolved-permission-key",
  "unresolved-notification-template",
  "unresolved-update-target",
  "unresolved-employee",
  "unresolved-fact",
  "unresolved-assignee-source",
  "unresolved-recipient-source",
  "missing-required-approval",
  "approval-outcome-without-approval",
] as const;

const documentedCodes: ReadonlySet<string> = new Set(
  WORKFLOW_VALIDATION_ERROR_CODES,
);

function issue(
  code: string,
  message: string,
  path: readonly (string | number)[],
): WorkflowValidationIssue {
  return { code, message, path };
}

function nodePath(
  key: string,
  ...rest: readonly (string | number)[]
): readonly (string | number)[] {
  return ["nodes", key, ...rest];
}

export type WorkflowGraphValidationInput = {
  definition: WorkflowDefinitionMetadata;
  nodes: readonly WorkflowGraphNode[];
  transitions: readonly WorkflowGraphTransition[];
  registry: WorkflowValidationRegistry;
};

type IndexedTransition = WorkflowGraphTransition & { index: number };

function adjacency(
  edges: readonly IndexedTransition[],
): Map<string, IndexedTransition[]> {
  const result = new Map<string, IndexedTransition[]>();
  for (const edge of edges) {
    const existing = result.get(edge.fromKey);
    if (existing === undefined) result.set(edge.fromKey, [edge]);
    else existing.push(edge);
  }
  return result;
}

function reverseReachable(
  roots: readonly string[],
  edges: readonly IndexedTransition[],
): Set<string> {
  const predecessors = new Map<string, string[]>();
  for (const edge of edges) {
    const existing = predecessors.get(edge.toKey);
    if (existing === undefined) predecessors.set(edge.toKey, [edge.fromKey]);
    else existing.push(edge.fromKey);
  }
  const seen = new Set<string>();
  const queue = [...roots];
  for (const root of roots) seen.add(root);
  while (queue.length > 0) {
    const key = queue.shift();
    if (key === undefined) break;
    for (const predecessor of predecessors.get(key) ?? []) {
      if (!seen.has(predecessor)) {
        seen.add(predecessor);
        queue.push(predecessor);
      }
    }
  }
  return seen;
}

function reachable(
  roots: readonly string[],
  edges: ReadonlyMap<string, readonly IndexedTransition[]>,
): Set<string> {
  const seen = new Set<string>();
  const queue = [...roots];
  for (const root of roots) seen.add(root);
  while (queue.length > 0) {
    const key = queue.shift();
    if (key === undefined) break;
    for (const edge of edges.get(key) ?? []) {
      if (!seen.has(edge.toKey)) {
        seen.add(edge.toKey);
        queue.push(edge.toKey);
      }
    }
  }
  return seen;
}

function findCycle(
  keys: readonly string[],
  edges: ReadonlyMap<string, readonly IndexedTransition[]>,
): readonly string[] | undefined {
  const state = new Map<string, "visiting" | "done">();
  for (const root of keys) {
    if (state.has(root)) continue;
    state.set(root, "visiting");
    const path = [root];
    const stack = [{ key: root, nextEdge: 0 }];
    while (stack.length > 0) {
      const frame = stack[stack.length - 1];
      if (frame === undefined) break;
      const outgoing = edges.get(frame.key) ?? [];
      if (frame.nextEdge < outgoing.length) {
        const edge = outgoing[frame.nextEdge];
        frame.nextEdge += 1;
        if (edge === undefined) continue;
        const targetState = state.get(edge.toKey);
        if (targetState === "visiting") {
          const start = path.indexOf(edge.toKey);
          return [...path.slice(Math.max(start, 0)), edge.toKey];
        }
        if (targetState === undefined) {
          state.set(edge.toKey, "visiting");
          path.push(edge.toKey);
          stack.push({ key: edge.toKey, nextEdge: 0 });
        }
      } else {
        state.set(frame.key, "done");
        stack.pop();
        path.pop();
      }
    }
  }
  return undefined;
}

function requiredOutcomes(
  type: WorkflowNodeType,
): readonly WorkflowTransitionOutcome[] {
  switch (type) {
    case "trigger":
    case "notification":
    case "update-field":
    case "create-task":
      return ["always"];
    case "condition":
      return ["true", "false"];
    case "approval":
      return ["approved", "rejected"];
    case "reject":
    case "complete":
    case "timeout":
    case "escalate":
      return [];
  }
}

function allowedOutcomes(
  type: WorkflowNodeType,
): readonly WorkflowTransitionOutcome[] {
  switch (type) {
    case "trigger":
    case "notification":
    case "update-field":
    case "create-task":
      return ["always"];
    case "condition":
      return ["true", "false"];
    case "approval":
      return ["approved", "rejected", "timeout"];
    case "reject":
    case "complete":
      return [];
    case "timeout":
    case "escalate":
      return ["always"];
  }
}

function walkCondition(
  condition: WorkflowCondition,
  path: readonly (string | number)[],
  visit: (
    leaf: WorkflowConditionLeaf,
    path: readonly (string | number)[],
  ) => void,
): void {
  if ("path" in condition) {
    visit(condition, path);
    return;
  }
  if ("not" in condition) {
    walkCondition(condition.not, [...path, "not"], visit);
    return;
  }
  const combinator = "all" in condition ? "all" : "any";
  const children = "all" in condition ? condition.all : condition.any;
  children.forEach((child, index) => {
    walkCondition(child, [...path, combinator, index], visit);
  });
}

/** Publish/import graph validation. Input is already grammar-decoded; the
 *  diagnostics here are the fail-closed semantic gate — every malformed or
 *  unresolved reference is named at its node/edge path. */
export function validateWorkflowGraph(
  input: WorkflowGraphValidationInput,
): WorkflowValidationIssue[] {
  const issues: WorkflowValidationIssue[] = [];
  const nodesByKey = new Map<string, WorkflowGraphNode>();

  input.nodes.forEach((node, index) => {
    if (nodesByKey.has(node.key)) {
      issues.push(
        issue("duplicate-node-key", `duplicate workflow node key ${node.key}`, [
          "nodes",
          index,
          "key",
        ]),
      );
    } else {
      nodesByKey.set(node.key, node);
    }
  });

  const transitions: IndexedTransition[] = input.transitions.map(
    (transition, index) => ({ ...transition, index }),
  );
  for (const transition of transitions) {
    if (!nodesByKey.has(transition.fromKey)) {
      issues.push(
        issue(
          "unresolved-node",
          `transition source node ${transition.fromKey} does not exist`,
          ["transitions", transition.index, "fromKey"],
        ),
      );
    }
    if (!nodesByKey.has(transition.toKey)) {
      issues.push(
        issue(
          "unresolved-node",
          `transition target node ${transition.toKey} does not exist`,
          ["transitions", transition.index, "toKey"],
        ),
      );
    }
  }

  const outgoing = new Map<string, IndexedTransition[]>();
  for (const transition of transitions) {
    if (!nodesByKey.has(transition.fromKey)) continue;
    const existing = outgoing.get(transition.fromKey);
    if (existing === undefined) outgoing.set(transition.fromKey, [transition]);
    else existing.push(transition);
  }

  const seenOutcomes = new Set<string>();
  for (const transition of transitions) {
    const identity = `${transition.fromKey}\0${transition.outcome}`;
    if (seenOutcomes.has(identity)) {
      issues.push(
        issue(
          "duplicate-outcome",
          `${transition.fromKey} emits outcome ${transition.outcome} more than once`,
          ["transitions", transition.index, "outcome"],
        ),
      );
    }
    seenOutcomes.add(identity);
  }

  for (const node of input.nodes) {
    const allowed = allowedOutcomes(node.type);
    const required = requiredOutcomes(node.type);
    const edges = outgoing.get(node.key) ?? [];
    for (const outcome of required) {
      if (!edges.some((edge) => edge.outcome === outcome)) {
        issues.push(
          issue(
            "missing-outcome",
            `${node.type} node ${node.key} must emit outcome ${outcome}`,
            nodePath(node.key),
          ),
        );
      }
    }
    for (const edge of edges) {
      if (!allowed.includes(edge.outcome)) {
        const terminal = node.type === "reject" || node.type === "complete";
        issues.push(
          issue(
            terminal ? "terminal-node-outcome" : "unexpected-outcome",
            terminal
              ? `terminal node ${node.key} cannot emit ${edge.outcome}`
              : `${node.type} node ${node.key} cannot emit outcome ${edge.outcome}`,
            ["transitions", edge.index, "outcome"],
          ),
        );
      }
    }
  }

  const triggerNodes = input.nodes.filter((node) => node.type === "trigger");
  if (triggerNodes.length === 0) {
    issues.push(
      issue("missing-trigger", "workflow must contain exactly one trigger", [
        "nodes",
      ]),
    );
  }
  if (triggerNodes.length > 1) {
    for (const trigger of triggerNodes.slice(1)) {
      issues.push(
        issue(
          "multiple-triggers",
          "workflow must contain exactly one trigger",
          nodePath(trigger.key),
        ),
      );
    }
  }

  const terminalNodes = input.nodes.filter(
    (node) => node.type === "reject" || node.type === "complete",
  );
  if (terminalNodes.length === 0) {
    issues.push(
      issue(
        "missing-terminal",
        "workflow must contain at least one reject or complete terminal",
        ["nodes"],
      ),
    );
  }

  const validEdges = transitions.filter(
    (transition) =>
      nodesByKey.has(transition.fromKey) && nodesByKey.has(transition.toKey),
  );
  const triggerKeys = triggerNodes.map((node) => node.key);
  const allAdjacency = adjacency(validEdges);
  const reachableFromTrigger =
    triggerKeys.length === 0
      ? new Set<string>()
      : reachable(triggerKeys, allAdjacency);
  if (triggerKeys.length > 0) {
    for (const node of input.nodes) {
      if (!reachableFromTrigger.has(node.key)) {
        issues.push(
          issue(
            "unreachable-node",
            `node ${node.key} is not reachable from the trigger`,
            nodePath(node.key),
          ),
        );
      }
    }
  }

  const mainTraversalEdges = validEdges.filter(
    (edge) => edge.outcome !== "timeout",
  );
  const reachableMain =
    triggerKeys.length === 0
      ? new Set<string>()
      : reachable(triggerKeys, adjacency(mainTraversalEdges));
  const mainEdges = mainTraversalEdges.filter((edge) =>
    reachableMain.has(edge.fromKey),
  );
  const mainKeys = input.nodes
    .filter((node) => reachableMain.has(node.key))
    .map((node) => node.key);
  const mainCycle = findCycle(mainKeys, adjacency(mainEdges));
  if (mainCycle !== undefined) {
    issues.push(
      issue(
        "graph-cycle",
        `main workflow graph contains a cycle: ${mainCycle.join(" → ")}`,
        nodePath(mainCycle[0] ?? "nodes"),
      ),
    );
  }

  if (triggerKeys.length > 0) {
    const mainTerminalKeys = terminalNodes
      .filter((node) => reachableMain.has(node.key))
      .map((node) => node.key);
    const canReachTerminal = reverseReachable(mainTerminalKeys, mainEdges);
    for (const key of mainKeys) {
      const node = nodesByKey.get(key);
      if (
        node !== undefined &&
        node.type !== "reject" &&
        node.type !== "complete" &&
        !canReachTerminal.has(key)
      ) {
        issues.push(
          issue(
            "missing-terminal-path",
            `node ${key} has a main path that never reaches a terminal`,
            nodePath(key),
          ),
        );
      }
    }
  }

  /* Single-active-path: rejoining inbound branches are legal by construction;
   * only simultaneous outbound work is a violation. `true`/`false` and
   * `approved`/`rejected` are mutually exclusive outcome families, while an
   * unconditional `always` beside any other edge — or duplicate outcomes —
   * would fork parallel live work. */
  for (const node of input.nodes) {
    const edges = (outgoing.get(node.key) ?? []).filter(
      (edge) => edge.outcome !== "timeout",
    );
    const counts = new Map<WorkflowTransitionOutcome, number>();
    for (const edge of edges) {
      counts.set(edge.outcome, (counts.get(edge.outcome) ?? 0) + 1);
    }
    const outcomes = [...counts.keys()];
    const duplicated = [...counts.values()].some((count) => count > 1);
    const alwaysFork = outcomes.includes("always") && outcomes.length > 1;
    const nonDecisionFork =
      node.type !== "condition" &&
      node.type !== "approval" &&
      outcomes.length > 1;
    if (duplicated || alwaysFork || nonDecisionFork) {
      issues.push(
        issue(
          "parallel-path",
          `node ${node.key} emits parallel simultaneous work; conditional branches may rejoin but fan-out is not valid`,
          nodePath(node.key),
        ),
      );
    }
  }

  const timeoutEdges = validEdges.filter((edge) => edge.outcome === "timeout");
  const slaMembership = new Set<string>();
  const rejoinNodes = new Set<string>();
  const rejoinEdges = new Set<number>();
  for (const timeoutEdge of timeoutEdges) {
    const branchNodes = new Set<string>([timeoutEdge.toKey]);
    const branchEdges: IndexedTransition[] = [];
    const queue = [timeoutEdge.toKey];
    while (queue.length > 0) {
      const key = queue.shift();
      if (key === undefined) break;
      for (const edge of validEdges.filter(
        (candidate) => candidate.fromKey === key,
      )) {
        branchEdges.push(edge);
        if (reachableMain.has(edge.toKey)) {
          if (!rejoinEdges.has(edge.index)) {
            rejoinEdges.add(edge.index);
            issues.push(
              issue(
                "sla-branch-rejoin",
                `SLA branch edge ${edge.fromKey} → ${edge.toKey} rejoins the main path`,
                ["transitions", edge.index, "toKey"],
              ),
            );
          }
          continue;
        }
        if (!branchNodes.has(edge.toKey)) {
          branchNodes.add(edge.toKey);
          queue.push(edge.toKey);
        }
      }
    }

    for (const key of branchNodes) slaMembership.add(key);
    if (branchNodes.size > 3) {
      issues.push(
        issue(
          "sla-branch-node-limit",
          `SLA branch at ${timeoutEdge.toKey} contains ${branchNodes.size} nodes; the bound is 3`,
          nodePath(timeoutEdge.toKey),
        ),
      );
    }
    let timeoutCount = 0;
    let escalateCount = 0;
    for (const key of branchNodes) {
      const node = nodesByKey.get(key);
      if (node === undefined) continue;
      if (reachableMain.has(key) && !rejoinNodes.has(key)) {
        rejoinNodes.add(key);
        issues.push(
          issue(
            "sla-branch-rejoin",
            `SLA branch node ${key} is also reachable on the main path`,
            nodePath(key),
          ),
        );
      }
      if (
        node.type !== "timeout" &&
        node.type !== "escalate" &&
        node.type !== "notification"
      ) {
        issues.push(
          issue(
            "sla-branch-node-type",
            `SLA branch node ${key} has invalid type ${node.type}`,
            nodePath(key, "type"),
          ),
        );
      }
      if (node.type === "timeout") timeoutCount += 1;
      if (node.type === "escalate") escalateCount += 1;
    }
    if (timeoutCount > 1) {
      issues.push(
        issue(
          "sla-multiple-timeout",
          `SLA branch at ${timeoutEdge.toKey} contains ${timeoutCount} timeout nodes`,
          nodePath(timeoutEdge.toKey),
        ),
      );
    }
    if (escalateCount > 1) {
      issues.push(
        issue(
          "sla-multiple-escalate",
          `SLA branch at ${timeoutEdge.toKey} contains ${escalateCount} escalate nodes`,
          nodePath(timeoutEdge.toKey),
        ),
      );
    }
    const branchCycle = findCycle(
      [...branchNodes],
      adjacency(
        branchEdges.filter(
          (edge) =>
            branchNodes.has(edge.fromKey) && branchNodes.has(edge.toKey),
        ),
      ),
    );
    if (branchCycle !== undefined) {
      issues.push(
        issue(
          "sla-branch-cycle",
          `SLA branch contains a cycle: ${branchCycle.join(" → ")}`,
          nodePath(branchCycle[0] ?? timeoutEdge.toKey),
        ),
      );
    }
  }

  for (const node of input.nodes) {
    if (node.type !== "timeout" && node.type !== "escalate") continue;
    if (reachableMain.has(node.key)) {
      issues.push(
        issue(
          "sla-node-on-main-path",
          `${node.type} node ${node.key} is an SLA-branch node and cannot appear on the main path`,
          nodePath(node.key, "type"),
        ),
      );
    } else if (!slaMembership.has(node.key)) {
      issues.push(
        issue(
          "sla-node-outside-branch",
          `${node.type} node ${node.key} is not inside an approval timeout branch`,
          nodePath(node.key, "type"),
        ),
      );
    }
  }

  const subjectWithType = input.registry.subjects.find(
    (subject) => subject.subjectType === input.definition.subjectType,
  );
  let subject: WorkflowSubjectRegistration | undefined;
  if (subjectWithType === undefined) {
    issues.push(
      issue(
        "unresolved-subject-type",
        `subject type ${input.definition.subjectType} is not registered`,
        ["definition", "subjectType"],
      ),
    );
  } else if (subjectWithType.type !== input.definition.type) {
    issues.push(
      issue(
        "unresolved-workflow-type",
        `workflow type ${input.definition.type} is not bound to subject type ${input.definition.subjectType}`,
        ["definition", "type"],
      ),
    );
  } else {
    subject = subjectWithType;
  }

  const permissionKeys = new Set(input.registry.permissionKeys);
  const templateKeys = new Set(input.registry.notificationTemplateKeys);
  const liveEmployeeIds = new Set(input.registry.liveEmployeeIds);

  const validateAssignee = (
    assignee: WorkflowAssignee,
    path: readonly (string | number)[],
  ): void => {
    if (
      subject !== undefined &&
      !subject.assigneeSources.includes(assignee.type)
    ) {
      issues.push(
        issue(
          "unresolved-assignee-source",
          `assignee source ${assignee.type} is not registered for ${subject.subjectType}`,
          [...path, "type"],
        ),
      );
    }
    if (
      assignee.type === "employee" &&
      !liveEmployeeIds.has(assignee.employeeId)
    ) {
      issues.push(
        issue(
          "unresolved-employee",
          `employee assignee ${assignee.employeeId} is not live`,
          [...path, "employeeId"],
        ),
      );
    }
    if (
      assignee.type === "permission" &&
      !permissionKeys.has(assignee.permission)
    ) {
      issues.push(
        issue(
          "unresolved-permission-key",
          `permission key ${assignee.permission} is not registered`,
          [...path, "permission"],
        ),
      );
    }
  };

  const validateRecipient = (
    recipient: WorkflowRecipient,
    path: readonly (string | number)[],
  ): void => {
    if (
      subject !== undefined &&
      !subject.recipientSources.includes(recipient.type)
    ) {
      issues.push(
        issue(
          "unresolved-recipient-source",
          `recipient source ${recipient.type} is not registered for ${subject.subjectType}`,
          [...path, "type"],
        ),
      );
    }
    if (
      recipient.type === "employee" &&
      !liveEmployeeIds.has(recipient.employeeId)
    ) {
      issues.push(
        issue(
          "unresolved-employee",
          `employee recipient ${recipient.employeeId} is not live`,
          [...path, "employeeId"],
        ),
      );
    }
    if (
      recipient.type === "permission" &&
      !permissionKeys.has(recipient.permission)
    ) {
      issues.push(
        issue(
          "unresolved-permission-key",
          `permission key ${recipient.permission} is not registered`,
          [...path, "permission"],
        ),
      );
    }
  };

  for (const node of input.nodes) {
    if (node.type === "trigger" && subject !== undefined) {
      const event = subject.events.find(
        (candidate) => candidate.eventType === node.config.eventType,
      );
      if (event === undefined) {
        issues.push(
          issue(
            "unresolved-event-type",
            `event type ${node.config.eventType} is not registered for ${subject.subjectType}`,
            nodePath(node.key, "config", "eventType"),
          ),
        );
      } else if (!subject.deliveries.includes(node.config.delivery)) {
        issues.push(
          issue(
            "delivery-not-permitted",
            `${subject.subjectType} does not permit ${node.config.delivery} trigger delivery`,
            nodePath(node.key, "config", "delivery"),
          ),
        );
      }
    }
    if (node.type === "approval") {
      validateAssignee(
        node.config.assignee,
        nodePath(node.key, "config", "assignee"),
      );
    }
    if (node.type === "create-task") {
      validateAssignee(
        node.config.assignee,
        nodePath(node.key, "config", "assignee"),
      );
    }
    if (node.type === "notification") {
      if (!templateKeys.has(node.config.templateKey)) {
        issues.push(
          issue(
            "unresolved-notification-template",
            `notification template ${node.config.templateKey} is not registered`,
            nodePath(node.key, "config", "templateKey"),
          ),
        );
      }
      node.config.recipients.forEach((recipient, index) => {
        validateRecipient(
          recipient,
          nodePath(node.key, "config", "recipients", index),
        );
      });
    }
    if (node.type === "update-field" && subject !== undefined) {
      const target = Object.hasOwn(subject.updateTargets, node.config.target)
        ? subject.updateTargets[node.config.target]
        : undefined;
      if (target === undefined) {
        issues.push(
          issue(
            "unresolved-update-target",
            `update target ${node.config.target} is not registered for ${subject.subjectType}`,
            nodePath(node.key, "config", "target"),
          ),
        );
      } else if (!target.valueSchema.safeParse(node.config.value).success) {
        issues.push(
          issue(
            "bad-value-type",
            `value does not conform to update target ${node.config.target}`,
            nodePath(node.key, "config", "value"),
          ),
        );
      }
    }
  }

  if (subject !== undefined) {
    const facts = new Map<string, WorkflowFactDefinition>();
    for (const [path, definition] of Object.entries(subject.factProjection)) {
      facts.set(path, definition);
    }
    for (const trigger of triggerNodes) {
      if (trigger.type !== "trigger") continue;
      const event = subject.events.find(
        (candidate) => candidate.eventType === trigger.config.eventType,
      );
      for (const [path, definition] of Object.entries(
        event?.factProjection ?? {},
      )) {
        if (!facts.has(path)) facts.set(path, definition);
      }
    }
    for (const node of input.nodes) {
      if (node.type !== "condition") continue;
      walkCondition(
        node.config,
        nodePath(node.key, "config"),
        (leaf, leafPath) => {
          const fact = facts.get(leaf.path);
          if (fact === undefined) {
            issues.push(
              issue(
                "unresolved-fact",
                `condition fact ${leaf.path} is not in the registered ${subject.subjectType} projection`,
                [...leafPath, "path"],
              ),
            );
            return;
          }
          const failure = validateWorkflowConditionLiteral(fact, leaf);
          if (failure !== undefined) {
            issues.push(
              issue(failure.code, failure.message, [
                ...leafPath,
                failure.pathPart,
              ]),
            );
          }
        },
      );
    }
  }

  if (subject?.approvalRequired === true && triggerKeys.length > 0) {
    const withoutApproval = mainEdges.filter((edge) => {
      const target = nodesByKey.get(edge.toKey);
      return target?.type !== "approval";
    });
    const bypassReachable = reachable(triggerKeys, adjacency(withoutApproval));
    for (const terminal of terminalNodes) {
      if (
        reachableMain.has(terminal.key) &&
        bypassReachable.has(terminal.key)
      ) {
        issues.push(
          issue(
            "missing-required-approval",
            `approval-required subject ${subject.subjectType} has a terminal main path without an approval node`,
            nodePath(terminal.key),
          ),
        );
      }
    }
  }

  const hasApprovalNode = input.nodes.some((node) => node.type === "approval");
  for (const node of input.nodes) {
    if (
      node.type === "complete" &&
      node.config.outcome === "approved" &&
      !hasApprovalNode
    ) {
      issues.push(
        issue(
          "approval-outcome-without-approval",
          "terminal outcome approved requires at least one approval node in the graph",
          nodePath(node.key, "config", "outcome"),
        ),
      );
    }
  }

  /* An update target whose registration declares a terminal outcome COMMITS
   * subject side effects at execution (the leave approval application moves
   * the request, balance, presence edge, and decision event). Any main path
   * continuing past it must end at a `complete` terminal carrying that
   * outcome — a routed `reject`, a divergent `complete`, or another human
   * wait would let the graph contradict already-committed state inside the
   * same transaction. */
  if (subject !== undefined) {
    const downstreamAdjacency = adjacency(mainEdges);
    for (const node of input.nodes) {
      if (node.type !== "update-field") continue;
      const target = Object.hasOwn(subject.updateTargets, node.config.target)
        ? subject.updateTargets[node.config.target]
        : undefined;
      if (target?.terminalOutcome === undefined) continue;
      for (const key of reachable([node.key], downstreamAdjacency)) {
        if (key === node.key) continue;
        const downstream = nodesByKey.get(key);
        if (downstream === undefined) continue;
        if (
          downstream.type === "approval" ||
          downstream.type === "create-task"
        ) {
          issues.push(
            issue(
              "update-target-downstream-wait",
              `update target ${node.config.target} commits terminal state — node ${downstream.key} waits on a human afterwards`,
              nodePath(downstream.key),
            ),
          );
        } else if (
          downstream.type === "reject" ||
          (downstream.type === "complete" &&
            downstream.config.outcome !== target.terminalOutcome)
        ) {
          issues.push(
            issue(
              "update-target-terminal-outcome",
              `update target ${node.config.target} commits terminal state — downstream ${downstream.type === "reject" ? "reject" : `complete outcome ${downstream.config.outcome}`} node ${downstream.key} must be a complete terminal with outcome ${target.terminalOutcome}`,
              nodePath(downstream.key),
            ),
          );
        }
      }
    }
  }

  return issues;
}

type ZodIssueLike = {
  code?: string | undefined;
  path?: readonly (string | number | symbol)[] | undefined;
  message?: string | undefined;
  params?: unknown;
  errors?: readonly (readonly ZodIssueLike[])[] | undefined;
};

function flattenZodIssues(issues: readonly ZodIssueLike[]): ZodIssueLike[] {
  const flattened: ZodIssueLike[] = [];
  for (const issueLike of issues) {
    if (
      issueLike.code === "invalid_union" &&
      issueLike.errors !== undefined &&
      issueLike.errors.length > 0
    ) {
      for (const branch of issueLike.errors) {
        flattened.push(...flattenZodIssues(branch));
      }
    } else {
      flattened.push(issueLike);
    }
  }
  return flattened;
}

function zodIssueCode(issueLike: ZodIssueLike): string {
  const params = issueLike.params;
  if (typeof params === "object" && params !== null && "code" in params) {
    const code = (params as { code?: unknown }).code;
    if (typeof code === "string" && documentedCodes.has(code)) return code;
  }
  const path = (issueLike.path ?? []).filter(
    (part): part is string | number =>
      typeof part === "string" || typeof part === "number",
  );
  const last = path[path.length - 1];
  if (
    last === "type" &&
    path.length === 3 &&
    path[0] === "nodes" &&
    typeof path[1] === "number"
  ) {
    return "unknown-node-type";
  }
  if (last === "outcome") return "unknown-outcome";
  if (last === "op") return "bad-operator";
  return "bad-value-type";
}

function zodIssues(error: z.ZodError): WorkflowValidationIssue[] {
  return flattenZodIssues(error.issues as ZodIssueLike[]).map((issueLike) => {
    const path = (issueLike.path ?? []).filter(
      (part): part is string | number =>
        typeof part === "string" || typeof part === "number",
    );
    return issue(
      zodIssueCode(issueLike),
      issueLike.message ?? "invalid workflow definition",
      path,
    );
  });
}

export type WorkflowDefinitionContentValidation = {
  value: WorkflowDefinitionContent | undefined;
  issues: WorkflowValidationIssue[];
};

/** The single publish/import gate: first the declarative grammar decode
 *  (closed node vocabulary + per-node config), then registry/graph validity.
 *  Shape-malformed content is already fail-closed and does not receive a
 *  second cascade of semantic diagnostics. */
export function validateWorkflowDefinitionContent(
  content: unknown,
  registry: WorkflowValidationRegistry,
): WorkflowDefinitionContentValidation {
  const parsed = workflowDefinitionContentSchema.safeParse(content);
  if (!parsed.success) {
    return { value: undefined, issues: zodIssues(parsed.error) };
  }
  return {
    value: parsed.data,
    issues: validateWorkflowGraph({ ...parsed.data, registry }),
  };
}
