import { z } from "zod";
import { isoDateTimeSchema, uuidSchema } from "./primitives.js";
import { definitionKeySchema } from "./primitives.js";
import {
  workflowConditionOperandShapeIssues,
  workflowConditionOpSchema,
} from "./workflow-conditions.js";

export const reportColumnKeySchema = z
  .string()
  .regex(/^[A-Za-z][A-Za-z0-9_-]{0,63}(?:\.[A-Za-z][A-Za-z0-9_-]{0,63}){0,3}$/);

export const reportColumnSchema = z.strictObject({
  key: reportColumnKeySchema,
  label: z.string().trim().min(1).max(200),
});
export type ReportColumn = z.infer<typeof reportColumnSchema>;

export type ReportConditionNode =
  | { field: string; op: string; value?: unknown }
  | { all: readonly ReportConditionNode[] }
  | { any: readonly ReportConditionNode[] }
  | { not: ReportConditionNode };

export const reportConditionLeafSchema = z
  .strictObject({
    field: reportColumnKeySchema,
    op: workflowConditionOpSchema,
    // Optional key, not merely an undefined-tolerant one: zod v4 treats
    // z.unknown() as a required object property, which made isNull/isNotNull
    // unusable — the absent operand failed the object parse while a supplied
    // one failed the operand-shape refinement.
    value: z.unknown().optional(),
  })
  .superRefine((leaf, ctx) => {
    // §12.2 reuses §4.4's operand shapes — the same helper the workflow leaf
    // grammar refines with, so the two grammars cannot drift. Unlike the
    // workflow leaf, the report leaf's `value` is deliberately untyped at
    // grammar level: money columns filter on {amountMinor,currencyCode}
    // objects, and per-column literal typing is the semantic layer's job.
    for (const shapeIssue of workflowConditionOperandShapeIssues(
      leaf.op,
      leaf.value,
      "value" in leaf,
    )) {
      ctx.addIssue({
        code: "custom",
        message: shapeIssue.message,
        path: ["value"],
        params: { code: shapeIssue.code },
      });
    }
  });

/** §12.2's filter algebra reuses §4.4's combinator family. The semantic
 *  literal/operator validation is deliberately delegated to the workflow
 *  condition machinery after adapting `field` to that machinery's `path`. */
export const reportFilterSchema: z.ZodType<ReportConditionNode> = z.lazy(() =>
  z.union([
    reportConditionLeafSchema,
    z.strictObject({ all: z.array(reportFilterSchema) }),
    z.strictObject({ any: z.array(reportFilterSchema) }),
    z.strictObject({ not: reportFilterSchema }),
  ]),
) as z.ZodType<ReportConditionNode>;

export const reportSortSchema = z.strictObject({
  key: reportColumnKeySchema,
  direction: z.enum(["asc", "desc"]),
});
export const reportGroupSchema = z.strictObject({ key: reportColumnKeySchema });
export const reportAggregationSchema = z.strictObject({
  op: z.enum(["count", "sum", "avg", "min", "max"]),
  key: reportColumnKeySchema.optional(),
  as: z.string().regex(/^[a-z][A-Za-z0-9_-]{0,63}$/),
});
export const reportPermissionKeySchema = z
  .string()
  .regex(/^[a-z][a-z0-9-]*:[a-z][a-z0-9-]*$/);

/** workflow-reporting §12.2 — declarative report payload. Every member is
 *  intentionally data-only; SQL, expressions, executable fragments, output
 *  formats beyond V1, and unknown top-level keys are grammar rejects. */
export const reportDefinitionPayloadSchema = z.strictObject({
  columns: z.array(reportColumnSchema).min(1).max(24),
  filters: reportFilterSchema.optional(),
  sorting: z.array(reportSortSchema).max(3).optional(),
  grouping: z.array(reportGroupSchema).max(2).optional(),
  aggregations: z.array(reportAggregationSchema).max(5).optional(),
  permissions: z.array(reportPermissionKeySchema).optional(),
  outputFormats: z
    .array(z.enum(["table", "csv"]))
    .min(1)
    .max(2)
    .refine((values) => new Set(values).size === values.length),
});
export type ReportDefinitionPayload = z.infer<
  typeof reportDefinitionPayloadSchema
>;

/** Portable envelope content. `dataSource` is sibling metadata here only:
 *  the durable table stores it as the indexed column and stores `definition`
 *  as the payload object, so the indexed copy remains authoritative. */
export const reportDefinitionContentSchema = z.strictObject({
  dataSource: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
  definition: reportDefinitionPayloadSchema,
});
export type ReportDefinitionContent = z.infer<
  typeof reportDefinitionContentSchema
>;

const auditShape = {
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
  createdBy: uuidSchema.nullable().optional(),
  deletedAt: isoDateTimeSchema.nullable().optional(),
  purgedAt: isoDateTimeSchema.nullable().optional(),
} as const;

/** workflow-reporting §11.1 — versioned report definition row. `version` is
 *  tenant revision vocabulary; `schemaVersion` is the grammar marker. */
export const reportDefinitionSchema = z.strictObject({
  tenantId: uuidSchema,
  id: uuidSchema,
  key: definitionKeySchema,
  keyNormalized: z.string().min(1),
  version: z.number().int().positive(),
  schemaVersion: z.literal(1),
  status: z.enum(["draft", "published", "superseded"]),
  name: z.string().trim().min(1).max(200),
  description: z.string().max(1000).nullable().optional(),
  dataSource: z.string().regex(/^[a-z][a-z0-9-]{0,63}$/),
  definition: reportDefinitionPayloadSchema,
  publishedAt: isoDateTimeSchema.nullable().optional(),
  publishedBy: uuidSchema.nullable().optional(),
  ...auditShape,
});
export type ReportDefinitionRow = z.infer<typeof reportDefinitionSchema>;
