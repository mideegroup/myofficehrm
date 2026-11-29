import { z } from "zod";

/**
 * Workflow inspection DTOs (P3-T4 — leave.md §10.1's
 * `GET /workflow/instances/:id` row): zod at the controller edge for
 * params, plain mappers for the response. The row shapes are the
 * shared core's — the platform layer carries wire mapping only (the
 * `platform/access` thin-delegation pattern).
 */
const uuid = z
  .string()
  .uuid()
  .transform((value) => value.toLowerCase());

export const uuidParam = uuid;

export interface WorkflowInstanceDto {
  id: string;
  type: string;
  /** NULL in Phase 3 — the built-in linear type; the Phase-5
   *  definition graph backfills (§7.2). */
  workflowDefinitionId: string | null;
  subjectType: string;
  subjectId: string;
  requestedBy: string | null;
  status: string;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface WorkflowTaskDto {
  id: string;
  workflowInstanceId: string;
  sequence: number;
  kind: string;
  /** NULL = §7.3's parked state. */
  assigneeEmployeeId: string | null;
  status: string;
  /** The REAL deciding user (delegate decisions keep the actual
   *  actor — §7.3). */
  decidedBy: string | null;
  decidedAt: string | null;
  comment: string | null;
  createdAt: string;
}

interface InstanceRowShape {
  id: string;
  type: string;
  workflowDefinitionId: string | null;
  subjectType: string;
  subjectId: string;
  requestedBy: string | null;
  status: string;
  createdAt: Date;
  updatedAt: Date;
  completedAt: Date | null;
}

interface TaskRowShape {
  id: string;
  workflowInstanceId: string;
  sequence: number;
  kind: string;
  assigneeEmployeeId: string | null;
  status: string;
  decidedBy: string | null;
  decidedAt: Date | null;
  comment: string | null;
  createdAt: Date;
}

export function toWorkflowInstanceDto(
  r: InstanceRowShape,
): WorkflowInstanceDto {
  return {
    id: r.id,
    type: r.type,
    workflowDefinitionId: r.workflowDefinitionId,
    subjectType: r.subjectType,
    subjectId: r.subjectId,
    requestedBy: r.requestedBy,
    status: r.status,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    completedAt: r.completedAt?.toISOString() ?? null,
  };
}

export function toWorkflowTaskDto(r: TaskRowShape): WorkflowTaskDto {
  return {
    id: r.id,
    workflowInstanceId: r.workflowInstanceId,
    sequence: r.sequence,
    kind: r.kind,
    assigneeEmployeeId: r.assigneeEmployeeId,
    status: r.status,
    decidedBy: r.decidedBy,
    decidedAt: r.decidedAt?.toISOString() ?? null,
    comment: r.comment,
    createdAt: r.createdAt.toISOString(),
  };
}
