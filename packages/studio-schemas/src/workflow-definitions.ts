import { z } from "zod";

import {
  definitionKeySchema,
  isoDateTimeSchema,
  permissionKeySchema,
  uuidSchema,
} from "./primitives.js";
import { workflowConditionSchema } from "./workflow-conditions.js";

export const WORKFLOW_NODE_TYPES = [
  "trigger",
  "condition",
  "approval",
  "notification",
  "update-field",
  "create-task",
  "reject",
  "complete",
  "timeout",
  "escalate",
] as const;
export type WorkflowNodeType = (typeof WORKFLOW_NODE_TYPES)[number];
export const workflowNodeTypeSchema = z.enum(WORKFLOW_NODE_TYPES);

export const WORKFLOW_TRANSITION_OUTCOMES = [
  "always",
  "true",
  "false",
  "approved",
  "rejected",
  "timeout",
] as const;
export type WorkflowTransitionOutcome =
  (typeof WORKFLOW_TRANSITION_OUTCOMES)[number];
export const workflowTransitionOutcomeSchema = z.enum(
  WORKFLOW_TRANSITION_OUTCOMES,
);

export const WORKFLOW_DELIVERY_MODES = ["transactional", "outbox"] as const;
export type WorkflowDeliveryMode = (typeof WORKFLOW_DELIVERY_MODES)[number];
export const workflowDeliveryModeSchema = z.enum(WORKFLOW_DELIVERY_MODES);

export const WORKFLOW_ASSIGNEE_SOURCE_TYPES = [
  "subject-manager",
  "employee",
  "permission",
] as const;
export type WorkflowAssigneeSourceType =
  (typeof WORKFLOW_ASSIGNEE_SOURCE_TYPES)[number];

export const WORKFLOW_RECIPIENT_SOURCE_TYPES = [
  "requester",
  "assignee",
  "employee",
  "permission",
  "delegates",
] as const;
export type WorkflowRecipientSourceType =
  (typeof WORKFLOW_RECIPIENT_SOURCE_TYPES)[number];

const registryKeyPattern = /^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/;
const registryKey = (label: string) =>
  z.string().regex(registryKeyPattern, `expected a dotted ${label} key`);

/** `workflow_instances.type` / `workflow_definitions.type` — the dotted,
 *  code-owned workflow binding key (`leave.request`). */
export const workflowTypeSchema = registryKey("workflow type");
/** `workflow_instances.subjectType` — the camelCase subject-registry key
 *  (`leaveRequest`). Shape only; pair membership is registry validation. */
export const workflowSubjectTypeSchema = z
  .string()
  .regex(/^[a-z][A-Za-z0-9]{0,63}$/, "expected a camelCase subject type");
export const workflowEventTypeSchema = registryKey("event type");
export const workflowNotificationTemplateKeySchema = registryKey(
  "notification template",
);
export const workflowUpdateTargetKeySchema = registryKey("update target");

export const workflowAssigneeSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("subject-manager") }),
  z.strictObject({
    type: z.literal("employee"),
    employeeId: uuidSchema,
  }),
  z.strictObject({
    type: z.literal("permission"),
    permission: permissionKeySchema,
  }),
]);
export type WorkflowAssignee = z.infer<typeof workflowAssigneeSchema>;

export const workflowRecipientSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("requester") }),
  z.strictObject({ type: z.literal("assignee") }),
  z.strictObject({
    type: z.literal("employee"),
    employeeId: uuidSchema,
  }),
  z.strictObject({
    type: z.literal("permission"),
    permission: permissionKeySchema,
  }),
  z.strictObject({ type: z.literal("delegates") }),
]);
export type WorkflowRecipient = z.infer<typeof workflowRecipientSchema>;

const positiveHours = z.number().finite().positive();

export const workflowTriggerConfigSchema = z.strictObject({
  eventType: workflowEventTypeSchema,
  delivery: workflowDeliveryModeSchema,
});
export type WorkflowTriggerConfig = z.infer<typeof workflowTriggerConfigSchema>;

export const workflowConditionConfigSchema = workflowConditionSchema;
export type WorkflowConditionConfig = z.infer<
  typeof workflowConditionConfigSchema
>;

export const workflowApprovalConfigSchema = z.strictObject({
  assignee: workflowAssigneeSchema,
  sla: z.strictObject({ afterHours: positiveHours }).optional(),
});
export type WorkflowApprovalConfig = z.infer<
  typeof workflowApprovalConfigSchema
>;

export const workflowNotificationConfigSchema = z.strictObject({
  templateKey: workflowNotificationTemplateKeySchema,
  recipients: z.array(workflowRecipientSchema).min(1),
});
export type WorkflowNotificationConfig = z.infer<
  typeof workflowNotificationConfigSchema
>;

export const workflowUpdateFieldConfigSchema = z.strictObject({
  target: workflowUpdateTargetKeySchema,
  value: z.json(),
});
export type WorkflowUpdateFieldConfig = z.infer<
  typeof workflowUpdateFieldConfigSchema
>;

export const workflowCreateTaskConfigSchema = z.strictObject({
  title: z.string().trim().min(1).max(200),
  instructions: z.string().max(4000).optional(),
  assignee: workflowAssigneeSchema,
  dueInHours: positiveHours.optional(),
});
export type WorkflowCreateTaskConfig = z.infer<
  typeof workflowCreateTaskConfigSchema
>;

export const workflowRejectConfigSchema = z.strictObject({
  reason: z.string().trim().min(1).max(1000),
});
export type WorkflowRejectConfig = z.infer<typeof workflowRejectConfigSchema>;

export const workflowCompleteConfigSchema = z.strictObject({
  outcome: z.enum(["approved", "completed"]),
});
export type WorkflowCompleteConfig = z.infer<
  typeof workflowCompleteConfigSchema
>;

export const workflowTimeoutConfigSchema = z.strictObject({});
export type WorkflowTimeoutConfig = z.infer<typeof workflowTimeoutConfigSchema>;

export const workflowEscalateConfigSchema = z.strictObject({
  target: z.enum(["next-approver", "delegation"]),
});
export type WorkflowEscalateConfig = z.infer<
  typeof workflowEscalateConfigSchema
>;

export const workflowNodeConfigSchemas = {
  trigger: workflowTriggerConfigSchema,
  condition: workflowConditionConfigSchema,
  approval: workflowApprovalConfigSchema,
  notification: workflowNotificationConfigSchema,
  "update-field": workflowUpdateFieldConfigSchema,
  "create-task": workflowCreateTaskConfigSchema,
  reject: workflowRejectConfigSchema,
  complete: workflowCompleteConfigSchema,
  timeout: workflowTimeoutConfigSchema,
  escalate: workflowEscalateConfigSchema,
} as const;

const graphNodeBase = {
  key: definitionKeySchema,
} as const;

export const workflowGraphNodeSchema = z.discriminatedUnion("type", [
  z.strictObject({
    ...graphNodeBase,
    type: z.literal("trigger"),
    config: workflowTriggerConfigSchema,
  }),
  z.strictObject({
    ...graphNodeBase,
    type: z.literal("condition"),
    config: workflowConditionConfigSchema,
  }),
  z.strictObject({
    ...graphNodeBase,
    type: z.literal("approval"),
    config: workflowApprovalConfigSchema,
  }),
  z.strictObject({
    ...graphNodeBase,
    type: z.literal("notification"),
    config: workflowNotificationConfigSchema,
  }),
  z.strictObject({
    ...graphNodeBase,
    type: z.literal("update-field"),
    config: workflowUpdateFieldConfigSchema,
  }),
  z.strictObject({
    ...graphNodeBase,
    type: z.literal("create-task"),
    config: workflowCreateTaskConfigSchema,
  }),
  z.strictObject({
    ...graphNodeBase,
    type: z.literal("reject"),
    config: workflowRejectConfigSchema,
  }),
  z.strictObject({
    ...graphNodeBase,
    type: z.literal("complete"),
    config: workflowCompleteConfigSchema,
  }),
  z.strictObject({
    ...graphNodeBase,
    type: z.literal("timeout"),
    config: workflowTimeoutConfigSchema,
  }),
  z.strictObject({
    ...graphNodeBase,
    type: z.literal("escalate"),
    config: workflowEscalateConfigSchema,
  }),
]);
export type WorkflowGraphNode = z.infer<typeof workflowGraphNodeSchema>;

export const workflowGraphTransitionSchema = z.strictObject({
  fromKey: definitionKeySchema,
  toKey: definitionKeySchema,
  outcome: workflowTransitionOutcomeSchema,
});
export type WorkflowGraphTransition = z.infer<
  typeof workflowGraphTransitionSchema
>;

/** Logical-definition metadata needed to promote a graph without tenant-local
 *  row ids. `key`, tenant-authored `version`, and envelope `schemaVersion`
 *  live on the §8.3 bundle entry — deliberately not duplicated here. */
export const workflowDefinitionMetadataSchema = z.strictObject({
  name: z.string().trim().min(1).max(200),
  description: z.string().max(1000).nullable().optional(),
  type: workflowTypeSchema,
  subjectType: workflowSubjectTypeSchema,
});
export type WorkflowDefinitionMetadata = z.infer<
  typeof workflowDefinitionMetadataSchema
>;

/** The portable publish/import graph payload: node keys are graph identity,
 *  never database ids, and the payload carries no tenant id or executable
 *  content. */
export const workflowDefinitionContentSchema = z.strictObject({
  definition: workflowDefinitionMetadataSchema,
  nodes: z.array(workflowGraphNodeSchema).min(1),
  transitions: z.array(workflowGraphTransitionSchema),
});
export type WorkflowDefinitionContent = z.infer<
  typeof workflowDefinitionContentSchema
>;

const auditShape = {
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
  createdBy: uuidSchema.nullable().optional(),
  deletedAt: isoDateTimeSchema.nullable().optional(),
  purgedAt: isoDateTimeSchema.nullable().optional(),
} as const;

/** workflow-reporting §2.1 — the logical workflow row. It intentionally has
 *  no `schemaVersion`: grammar versioning belongs to immutable versions and
 *  their content rows, while the logical row is administrative identity. */
export const workflowDefinitionRowSchema = z.strictObject({
  tenantId: uuidSchema,
  id: uuidSchema,
  key: definitionKeySchema,
  name: z.string().trim().min(1).max(200),
  description: z.string().max(1000).nullable().optional(),
  type: workflowTypeSchema,
  subjectType: workflowSubjectTypeSchema,
  ...auditShape,
});
export type WorkflowDefinitionRow = z.infer<typeof workflowDefinitionRowSchema>;

/** workflow-reporting §2.2 — the grammar-versioned definition row consumed
 *  by `decodeDef`. `version` is the tenant-authored revision and stays
 *  vocabulary-distinct from the literal grammar `schemaVersion`. */
export const workflowVersionSchema = z.strictObject({
  tenantId: uuidSchema,
  id: uuidSchema,
  workflowDefinitionId: uuidSchema,
  version: z.number().int().positive(),
  schemaVersion: z.literal(1),
  status: z.enum(["draft", "published", "superseded"]),
  publishedAt: isoDateTimeSchema.nullable().optional(),
  publishedBy: uuidSchema.nullable().optional(),
  ...auditShape,
});
export type WorkflowVersion = z.infer<typeof workflowVersionSchema>;

const nodeRowBase = {
  tenantId: uuidSchema,
  id: uuidSchema,
  workflowVersionId: uuidSchema,
  key: definitionKeySchema,
  schemaVersion: z.literal(1),
  ...auditShape,
} as const;

export const workflowNodeSchema = z.discriminatedUnion("type", [
  z.strictObject({
    ...nodeRowBase,
    type: z.literal("trigger"),
    config: workflowTriggerConfigSchema,
  }),
  z.strictObject({
    ...nodeRowBase,
    type: z.literal("condition"),
    config: workflowConditionConfigSchema,
  }),
  z.strictObject({
    ...nodeRowBase,
    type: z.literal("approval"),
    config: workflowApprovalConfigSchema,
  }),
  z.strictObject({
    ...nodeRowBase,
    type: z.literal("notification"),
    config: workflowNotificationConfigSchema,
  }),
  z.strictObject({
    ...nodeRowBase,
    type: z.literal("update-field"),
    config: workflowUpdateFieldConfigSchema,
  }),
  z.strictObject({
    ...nodeRowBase,
    type: z.literal("create-task"),
    config: workflowCreateTaskConfigSchema,
  }),
  z.strictObject({
    ...nodeRowBase,
    type: z.literal("reject"),
    config: workflowRejectConfigSchema,
  }),
  z.strictObject({
    ...nodeRowBase,
    type: z.literal("complete"),
    config: workflowCompleteConfigSchema,
  }),
  z.strictObject({
    ...nodeRowBase,
    type: z.literal("timeout"),
    config: workflowTimeoutConfigSchema,
  }),
  z.strictObject({
    ...nodeRowBase,
    type: z.literal("escalate"),
    config: workflowEscalateConfigSchema,
  }),
]);
export type WorkflowNode = z.infer<typeof workflowNodeSchema>;

export const workflowTransitionSchema = z.strictObject({
  tenantId: uuidSchema,
  id: uuidSchema,
  workflowVersionId: uuidSchema,
  fromNodeId: uuidSchema,
  toNodeId: uuidSchema,
  outcome: workflowTransitionOutcomeSchema,
  schemaVersion: z.literal(1),
  ...auditShape,
});
export type WorkflowTransition = z.infer<typeof workflowTransitionSchema>;
