import { z } from "zod";

/** Workflow REST wire mapping. Runtime inspection keeps the Phase-3 row shape
 * and now exposes the pinned graph position/context truthfully; tasks carry
 * the operational completion/escalation fields the generalized task surface
 * needs. */
const uuid = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());

export const uuidParam = uuid;

export const workflowTasksQuerySchema = z.strictObject({
  status: z
    .enum([
      "pending",
      "approved",
      "rejected",
      "completed",
      "skipped",
      "cancelled",
    ])
    .optional(),
  assignee: uuid.optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().positive().max(100).optional(),
});

function iso(value: Date | null | undefined): string | null {
  return value?.toISOString() ?? null;
}

export function toWorkflowInstanceDto(r: {
  id: string;
  type: string;
  workflowDefinitionId: string | null;
  workflowVersionId: string | null;
  currentNodeId: string | null;
  context: unknown;
  subjectType: string;
  subjectId: string;
  requestedBy: string | null;
  status: string;
  createdAt: Date;
  updatedAt: Date;
  completedAt: Date | null;
}) {
  return {
    id: r.id,
    type: r.type,
    workflowDefinitionId: r.workflowDefinitionId,
    workflowVersionId: r.workflowVersionId,
    currentNodeId: r.currentNodeId,
    context: r.context,
    subjectType: r.subjectType,
    subjectId: r.subjectId,
    requestedBy: r.requestedBy,
    status: r.status,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    completedAt: iso(r.completedAt),
  };
}

export function toWorkflowTaskDto(r: {
  id: string;
  workflowInstanceId: string;
  workflowNodeId: string | null;
  sequence: number;
  kind: string;
  title: string | null;
  instructions: string | null;
  assigneeEmployeeId: string | null;
  status: string;
  decidedBy: string | null;
  decidedAt: Date | null;
  comment: string | null;
  dueAt: Date | null;
  reminderDueAt: Date | null;
  timeoutDueAt: Date | null;
  remindedAt: Date | null;
  timedOutAt: Date | null;
  escalatedAt: Date | null;
  escalationTarget: string | null;
  escalatedToEmployeeId: string | null;
  completedBy: string | null;
  completedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: r.id,
    workflowInstanceId: r.workflowInstanceId,
    workflowNodeId: r.workflowNodeId,
    sequence: r.sequence,
    kind: r.kind,
    title: r.title,
    instructions: r.instructions,
    assigneeEmployeeId: r.assigneeEmployeeId,
    status: r.status,
    decidedBy: r.decidedBy,
    decidedAt: iso(r.decidedAt),
    comment: r.comment,
    dueAt: iso(r.dueAt),
    reminderDueAt: iso(r.reminderDueAt),
    timeoutDueAt: iso(r.timeoutDueAt),
    remindedAt: iso(r.remindedAt),
    timedOutAt: iso(r.timedOutAt),
    escalatedAt: iso(r.escalatedAt),
    escalationTarget: r.escalationTarget,
    escalatedToEmployeeId: r.escalatedToEmployeeId,
    completedBy: r.completedBy,
    completedAt: iso(r.completedAt),
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

export function isoDate(value: Date | null | undefined): string | null {
  return iso(value);
}
