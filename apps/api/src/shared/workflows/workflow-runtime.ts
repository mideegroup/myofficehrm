import type { WorkflowCondition } from "@myofficehrm/studio-schemas";

import type {
  WorkflowGraphRows,
  WorkflowNodeRow,
  WorkflowTransitionRow,
} from "./workflow.repository.js";

export interface RuntimeGraph {
  rows: WorkflowGraphRows;
  nodesById: Map<string, WorkflowNodeRow>;
  nodesByKey: Map<string, WorkflowNodeRow>;
  transitions: (WorkflowTransitionRow & { fromKey: string; toKey: string })[];
}

/** Rows → key-addressed graph. A dangling endpoint is NOT silently
 *  dropped: the conversion fails and the runtime refuses execution. */
export function runtimeGraph(
  rows: WorkflowGraphRows,
): RuntimeGraph | undefined {
  const nodesById = new Map(rows.nodes.map((node) => [node.id, node]));
  const nodesByKey = new Map(rows.nodes.map((node) => [node.key, node]));
  const transitions: RuntimeGraph["transitions"] = [];
  for (const edge of rows.transitions) {
    const from = nodesById.get(edge.fromNodeId);
    const to = nodesById.get(edge.toNodeId);
    if (from === undefined || to === undefined) return undefined;
    transitions.push({ ...edge, fromKey: from.key, toKey: to.key });
  }
  return { rows, nodesById, nodesByKey, transitions };
}

export function outcomeEdge(
  graph: RuntimeGraph,
  fromNodeId: string,
  outcome: string,
): RuntimeGraph["transitions"][number] | undefined {
  return graph.transitions.find(
    (edge) => edge.fromNodeId === fromNodeId && edge.outcome === outcome,
  );
}

function factValue(context: Record<string, unknown>, path: string): unknown {
  const facts =
    typeof context["facts"] === "object" && context["facts"] !== null
      ? (context["facts"] as Record<string, unknown>)
      : {};
  if (path in facts) return facts[path];
  let current: unknown = context;
  for (const part of path.split(".")) {
    if (typeof current !== "object" || current === null) return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

function compare(op: string, left: unknown, right: unknown): boolean {
  if (op === "lt") return compareOrdered(left, right) < 0;
  if (op === "lte") return compareOrdered(left, right) <= 0;
  if (op === "gt") return compareOrdered(left, right) > 0;
  return compareOrdered(left, right) >= 0;
}

function compareOrdered(left: unknown, right: unknown): number {
  if (typeof left === "number" && typeof right === "number")
    return left - right;
  if (typeof left === "string" && typeof right === "string") {
    return left < right ? -1 : left > right ? 1 : 0;
  }
  return Number.NaN;
}

/** §4.4 evaluation over the registry-projected context — strict values,
 *  no coercion, no functions/arbitrary expressions. Invalid comparisons
 *  evaluate false (a routing outcome), never an exception bypass. */
export function evaluateWorkflowCondition(
  condition: WorkflowCondition,
  context: Record<string, unknown>,
): boolean {
  if ("all" in condition) {
    return condition.all.every((child) =>
      evaluateWorkflowCondition(child, context),
    );
  }
  if ("any" in condition) {
    return condition.any.some((child) =>
      evaluateWorkflowCondition(child, context),
    );
  }
  if ("not" in condition)
    return !evaluateWorkflowCondition(condition.not, context);
  const left = factValue(context, condition.path);
  const right = condition.value;
  switch (condition.op) {
    case "eq":
      return left === right;
    case "ne":
      return left !== right;
    case "in":
      return Array.isArray(right) && right.some((entry) => entry === left);
    case "notIn":
      return Array.isArray(right) && !right.some((entry) => entry === left);
    case "lt":
    case "lte":
    case "gt":
    case "gte":
      return compare(condition.op, left, right);
    case "contains":
      return (
        typeof left === "string" &&
        typeof right === "string" &&
        left.includes(right)
      );
    case "startsWith":
      return (
        typeof left === "string" &&
        typeof right === "string" &&
        left.startsWith(right)
      );
    case "isNull":
      return left === null || left === undefined;
    case "isNotNull":
      return left !== null && left !== undefined;
  }
}

export function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/** §6.2's hard 32KiB context bound — checked before every write so an
 *  update target's output can never grow the row into a document store. */
export function assertContextBounded(context: unknown): void {
  const bytes = Buffer.byteLength(JSON.stringify(context ?? {}), "utf8");
  if (bytes > 32768) {
    throw new Error(`workflow instance context exceeds 32KiB (${bytes} bytes)`);
  }
}
