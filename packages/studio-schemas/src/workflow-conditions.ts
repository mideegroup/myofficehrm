import { z } from "zod";

import { isoDateSchema, isoDateTimeSchema, uuidSchema } from "./primitives.js";

export const WORKFLOW_CONDITION_OPS = [
  "eq",
  "ne",
  "in",
  "notIn",
  "lt",
  "lte",
  "gt",
  "gte",
  "contains",
  "startsWith",
  "isNull",
  "isNotNull",
] as const;
export type WorkflowConditionOp = (typeof WORKFLOW_CONDITION_OPS)[number];
export const workflowConditionOpSchema = z.enum(WORKFLOW_CONDITION_OPS);

export const WORKFLOW_FACT_TYPES = [
  "string",
  "number",
  "boolean",
  "date",
  "date-time",
  "uuid",
] as const;
export type WorkflowFactType = (typeof WORKFLOW_FACT_TYPES)[number];
export const workflowFactTypeSchema = z.enum(WORKFLOW_FACT_TYPES);

export type WorkflowFactDefinition = {
  type: WorkflowFactType;
  nullable?: boolean | undefined;
};

export type WorkflowConditionScalar = string | number | boolean | null;
export type WorkflowConditionLiteral =
  WorkflowConditionScalar | readonly WorkflowConditionScalar[];
export type WorkflowConditionLeaf = {
  path: string;
  op: WorkflowConditionOp;
  value?: WorkflowConditionLiteral | undefined;
};
export type WorkflowCondition =
  | WorkflowConditionLeaf
  | { all: readonly WorkflowCondition[] }
  | { any: readonly WorkflowCondition[] }
  | { not: WorkflowCondition };

const scalarLiteralSchema = z.union([
  z.string(),
  z.number().finite(),
  z.boolean(),
  z.null(),
]);
const literalArraySchema = z.array(scalarLiteralSchema);
const workflowConditionLiteralSchema = z.union([
  scalarLiteralSchema,
  literalArraySchema,
]);

/** Projected fact keys are exact context paths chosen by the code-owned
 *  subject registry. The dotted form permits a registry to namespace its
 *  projection (`facts.amount`) without opening arbitrary subject traversal:
 *  membership, not shape, is the authorization boundary. */
export const workflowFactPathSchema = z
  .string()
  .regex(
    /^[A-Za-z][A-Za-z0-9_-]{0,63}(?:\.[A-Za-z][A-Za-z0-9_-]{0,63}){0,3}$/,
    "expected a registry-projected context path",
  );

export const workflowConditionLeafSchema = z
  .strictObject({
    path: workflowFactPathSchema,
    op: workflowConditionOpSchema,
    value: workflowConditionLiteralSchema.optional(),
  })
  .superRefine((leaf, ctx) => {
    if ((leaf.op === "isNull" || leaf.op === "isNotNull") && "value" in leaf) {
      ctx.addIssue({
        code: "custom",
        message: `${leaf.op} does not take a value`,
        path: ["value"],
        params: { code: "bad-operator" },
      });
    }
    if (
      leaf.op !== "isNull" &&
      leaf.op !== "isNotNull" &&
      leaf.value === undefined
    ) {
      ctx.addIssue({
        code: "custom",
        message: `${leaf.op} requires a literal value`,
        path: ["value"],
        params: { code: "bad-operator" },
      });
    }
    if (
      (leaf.op === "in" || leaf.op === "notIn") &&
      !Array.isArray(leaf.value)
    ) {
      ctx.addIssue({
        code: "custom",
        message: `${leaf.op} requires a literal array`,
        path: ["value"],
        params: { code: "bad-value-type" },
      });
    }
    if (
      (leaf.op === "lt" ||
        leaf.op === "lte" ||
        leaf.op === "gt" ||
        leaf.op === "gte") &&
      (Array.isArray(leaf.value) ||
        (typeof leaf.value !== "number" && typeof leaf.value !== "string"))
    ) {
      ctx.addIssue({
        code: "custom",
        message: `${leaf.op} requires a number, date, or date-time literal`,
        path: ["value"],
        params: { code: "bad-value-type" },
      });
    }
    if (
      (leaf.op === "contains" || leaf.op === "startsWith") &&
      typeof leaf.value !== "string"
    ) {
      ctx.addIssue({
        code: "custom",
        message: `${leaf.op} requires a string literal`,
        path: ["value"],
        params: { code: "bad-value-type" },
      });
    }
  });

export const workflowConditionSchema: z.ZodType<WorkflowCondition> = z
  .lazy(() =>
    z.union([
      workflowConditionLeafSchema,
      z.strictObject({ all: z.array(workflowConditionSchema) }),
      z.strictObject({ any: z.array(workflowConditionSchema) }),
      z.strictObject({ not: workflowConditionSchema }),
    ]),
  )
  .superRefine((condition, ctx) => {
    const analysis = analyzeWorkflowCondition(condition);
    if (analysis.depth > 3) {
      ctx.addIssue({
        code: "custom",
        message: "workflow condition nesting depth exceeds 3",
        params: { code: "depth-limit" },
      });
    }
    if (analysis.leaves > 12) {
      ctx.addIssue({
        code: "custom",
        message: "workflow condition leaf count exceeds 12",
        params: { code: "leaf-limit" },
      });
    }
  });

export function analyzeWorkflowCondition(condition: WorkflowCondition): {
  depth: number;
  leaves: number;
} {
  function walk(
    node: WorkflowCondition,
    depth: number,
  ): { depth: number; leaves: number } {
    if ("path" in node) return { depth, leaves: 1 };
    if ("not" in node) return walk(node.not, depth + 1);
    const children = "all" in node ? node.all : node.any;
    if (children.length === 0) return { depth, leaves: 0 };
    const results = children.map((child) => walk(child, depth + 1));
    return {
      depth: Math.max(...results.map((result) => result.depth)),
      leaves: results.reduce((total, result) => total + result.leaves, 0),
    };
  }
  return walk(condition, 1);
}

export function collectWorkflowConditionLeaves(
  condition: WorkflowCondition,
): WorkflowConditionLeaf[] {
  const leaves: WorkflowConditionLeaf[] = [];
  function walk(node: WorkflowCondition): void {
    if ("path" in node) {
      leaves.push(node);
    } else if ("not" in node) {
      walk(node.not);
    } else {
      for (const child of "all" in node ? node.all : node.any) walk(child);
    }
  }
  walk(condition);
  return leaves;
}

export const workflowFactValueSchemas = {
  string: z.string(),
  number: z.number().finite(),
  boolean: z.boolean(),
  date: isoDateSchema,
  "date-time": isoDateTimeSchema,
  uuid: uuidSchema,
} as const;

export function workflowLiteralConforms(
  fact: WorkflowFactDefinition,
  value: unknown,
): boolean {
  if (value === null) return fact.nullable === true;
  return workflowFactValueSchemas[fact.type].safeParse(value).success;
}

export type WorkflowConditionLiteralFailure = {
  code: "bad-operator" | "bad-value-type";
  message: string;
  pathPart: "op" | "value";
};

/** Type-check one leaf against the registry-projected fact. The grammar
 *  schema proves shape; this second layer proves the typed minimum-necessary
 *  contract without coercion. */
export function validateWorkflowConditionLiteral(
  fact: WorkflowFactDefinition,
  leaf: WorkflowConditionLeaf,
): WorkflowConditionLiteralFailure | undefined {
  if (leaf.op === "isNull" || leaf.op === "isNotNull") return undefined;

  if (
    (leaf.op === "lt" ||
      leaf.op === "lte" ||
      leaf.op === "gt" ||
      leaf.op === "gte") &&
    !(
      fact.type === "number" ||
      fact.type === "date" ||
      fact.type === "date-time"
    )
  ) {
    return {
      code: "bad-operator",
      message: `operator ${leaf.op} is not valid for ${fact.type}`,
      pathPart: "op",
    };
  }
  if (
    (leaf.op === "contains" || leaf.op === "startsWith") &&
    fact.type !== "string"
  ) {
    return {
      code: "bad-operator",
      message: `operator ${leaf.op} is not valid for ${fact.type}`,
      pathPart: "op",
    };
  }

  const value = leaf.value;
  if (leaf.op === "in" || leaf.op === "notIn") {
    if (!Array.isArray(value)) return undefined;
    return value.every((entry) => workflowLiteralConforms(fact, entry))
      ? undefined
      : {
          code: "bad-value-type",
          message: `${leaf.op} elements do not conform to ${fact.type}`,
          pathPart: "value",
        };
  }
  return workflowLiteralConforms(fact, value)
    ? undefined
    : {
        code: "bad-value-type",
        message: `${leaf.op} literal does not conform to ${fact.type}`,
        pathPart: "value",
      };
}
