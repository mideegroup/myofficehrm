import { z } from "zod";

import {
  currencyValueSchema,
  fieldValueSchemas,
  type CurrencyValue,
  type FieldType,
} from "./field-types.js";
import { conditionFieldKeySchema, optionKeySchema } from "./primitives.js";

export const CONDITION_OPS = [
  "eq",
  "neq",
  "in",
  "notIn",
  "lt",
  "lte",
  "gt",
  "gte",
  "empty",
  "notEmpty",
] as const;
export type ConditionOp = (typeof CONDITION_OPS)[number];
export const conditionOpSchema = z.enum(CONDITION_OPS);

export type ConditionScalar = string | number | boolean | null;
export type ConditionLiteral =
  ConditionScalar | readonly ConditionScalar[] | CurrencyValue;
export type ConditionLeaf = {
  field: string;
  op: ConditionOp;
  value?: ConditionLiteral | undefined;
};
export type Condition =
  | ConditionLeaf
  | { all: readonly Condition[] }
  | { any: readonly Condition[] }
  | { not: Condition };

const scalarLiteralSchema = z.union([
  z.string(),
  z.number().finite(),
  z.boolean(),
  z.null(),
]);
const literalArraySchema = z.array(scalarLiteralSchema);
const conditionLiteralSchema = z.union([
  scalarLiteralSchema,
  literalArraySchema,
  currencyValueSchema,
]);

function containsDynamicOperand(value: unknown): boolean {
  if (value === "today" || value === "now()") return true;
  return Array.isArray(value) && value.some(containsDynamicOperand);
}

export const conditionLeafSchema = z
  .strictObject({
    field: conditionFieldKeySchema,
    op: conditionOpSchema,
    value: conditionLiteralSchema.optional(),
  })
  .superRefine((leaf, ctx) => {
    if ((leaf.op === "empty" || leaf.op === "notEmpty") && "value" in leaf) {
      ctx.addIssue({
        code: "custom",
        message: `${leaf.op} does not take a value`,
        path: ["value"],
        params: { code: "bad-operator" },
      });
    }
    if (
      leaf.op !== "empty" &&
      leaf.op !== "notEmpty" &&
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
      (Array.isArray(leaf.value) || typeof leaf.value === "object")
    ) {
      ctx.addIssue({
        code: "custom",
        message: `${leaf.op} requires a scalar literal`,
        path: ["value"],
        params: { code: "bad-value-type" },
      });
    }
    if (containsDynamicOperand(leaf.value)) {
      ctx.addIssue({
        code: "custom",
        message: "dynamic date operands are not valid in conditions",
        path: ["value"],
        params: { code: "bad-value-type" },
      });
    }
  });

export const conditionSchema: z.ZodType<Condition> = z
  .lazy(() =>
    z.union([
      conditionLeafSchema,
      z.strictObject({ all: z.array(conditionSchema) }),
      z.strictObject({ any: z.array(conditionSchema) }),
      z.strictObject({ not: conditionSchema }),
    ]),
  )
  .superRefine((condition, ctx) => {
    const analysis = analyzeCondition(condition);
    if (analysis.depth > 3) {
      ctx.addIssue({
        code: "custom",
        message: "condition nesting depth exceeds 3",
        params: { code: "depth-limit" },
      });
    }
    if (analysis.leaves > 16) {
      ctx.addIssue({
        code: "custom",
        message: "condition leaf count exceeds 16",
        params: { code: "leaf-limit" },
      });
    }
  });

export const conditionOrLiteralBooleanSchema = z.union([
  z.boolean(),
  conditionSchema,
]);
export type ConditionOrLiteralBoolean = z.infer<
  typeof conditionOrLiteralBooleanSchema
>;

export function analyzeCondition(condition: Condition): {
  depth: number;
  leaves: number;
} {
  function walk(
    node: Condition,
    depth: number,
  ): { depth: number; leaves: number } {
    if ("field" in node) return { depth, leaves: 1 };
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

export function validateConditionLiteral(
  type: FieldType,
  leaf: ConditionLeaf,
): string | undefined {
  if (leaf.op === "empty" || leaf.op === "notEmpty") return undefined;
  const value = leaf.value;
  if (value === undefined) return undefined;
  if (
    leaf.op === "lt" ||
    leaf.op === "lte" ||
    leaf.op === "gt" ||
    leaf.op === "gte"
  ) {
    return fieldValueSchemas[type].safeParse(value).success
      ? undefined
      : `${leaf.op} literal does not conform to ${type}`;
  }
  if (leaf.op === "in" || leaf.op === "notIn") {
    if (!Array.isArray(value)) return undefined;
    const elementSchema =
      type === "multi-select" ? optionKeySchema : fieldValueSchemas[type];
    return value.some(
      (entry) => entry !== null && !elementSchema.safeParse(entry).success,
    )
      ? `${leaf.op} elements do not conform to ${type}`
      : undefined;
  }
  if (value === null) return undefined;
  return fieldValueSchemas[type].safeParse(value).success
    ? undefined
    : `${leaf.op} literal does not conform to ${type}`;
}

export function collectConditionLeaves(condition: Condition): ConditionLeaf[] {
  const leaves: ConditionLeaf[] = [];
  function walk(node: Condition): void {
    if ("field" in node) {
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

export function collectConditionFields(condition: Condition): string[] {
  const fields = new Set<string>();
  function walk(node: Condition): void {
    if ("field" in node) {
      fields.add(node.field);
    } else if ("not" in node) {
      walk(node.not);
    } else {
      for (const child of "all" in node ? node.all : node.any) walk(child);
    }
  }
  walk(condition);
  return [...fields];
}
