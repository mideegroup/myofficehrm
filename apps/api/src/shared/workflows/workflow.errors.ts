import { HttpException, HttpStatus } from "@nestjs/common";

/**
 * Workflow-core error helpers (P3-T4, leave.md §7.3 + §10.2) —
 * canon-envelope `HttpException`s, same convention as `leave.errors.ts`.
 *
 * `APPROVAL_NOT_ASSIGNED` / `APPROVAL_TASK_STATE` are the §10.2
 * verbatim names — task-assignment denial is a 403 (the decide path
 * answers authority, never existence), task-state conflicts are 409.
 * `WORKFLOW_INSTANCE_PENDING` covers §7.1's one-live-process race —
 * a second pending instance on the same subject is a domain conflict,
 * never a raw 23505; `WORKFLOW_INSTANCE_STATE` covers a cancel (or a
 * derivation write) attempted on an already-terminal instance.
 * Reject-without-comment rides the shared `VALIDATION_FAILED` (§7.3's
 * named 422 — see `shared/auth/errors.ts`).
 */
export const WORKFLOW_ERROR_CODES = {
  NOT_FOUND: "NOT_FOUND",
  WORKFLOW_INSTANCE_PENDING: "WORKFLOW_INSTANCE_PENDING",
  WORKFLOW_INSTANCE_STATE: "WORKFLOW_INSTANCE_STATE",
  APPROVAL_NOT_ASSIGNED: "APPROVAL_NOT_ASSIGNED",
  APPROVAL_TASK_STATE: "APPROVAL_TASK_STATE",
  WORKFLOW_DEFINITION_UNAVAILABLE: "WORKFLOW_DEFINITION_UNAVAILABLE",
} as const;

/** Cross-tenant ids are RLS-invisible; unauthorized inspection also
 *  answers 404 (the anti-leak precedent — a readable row never proves
 *  existence to an uncovered caller). */
export function workflowNotFound(entity: string): HttpException {
  return new HttpException(
    { code: WORKFLOW_ERROR_CODES.NOT_FOUND, message: `${entity} not found` },
    HttpStatus.NOT_FOUND,
  );
}

/** §7.1 — `UNIQUE (tenant_id, subjectType, subjectId) WHERE
 *  status='pending'`: ONE live approval process per subject. The mint's
 *  raced second insert surfaces this, never a raw unique violation. */
export function workflowInstancePending(): HttpException {
  return new HttpException(
    {
      code: WORKFLOW_ERROR_CODES.WORKFLOW_INSTANCE_PENDING,
      message:
        "the subject already has a pending workflow instance — one live approval process per subject (§7.1)",
    },
    HttpStatus.CONFLICT,
  );
}

/** A `rejected`/`cancelled` instance is immutable history — cancel or
 *  derivation writes on it conflict. `approved` is NOT in this set:
 *  §8.1's `approved → cancelled` withdrawal row is a live transition. */
export function workflowInstanceState(current: string): HttpException {
  return new HttpException(
    {
      code: WORKFLOW_ERROR_CODES.WORKFLOW_INSTANCE_STATE,
      message: `WorkflowInstance is already ${current} — terminal instances are immutable history`,
      details: { current },
    },
    HttpStatus.CONFLICT,
  );
}

/** §7.3 — the three decide paths (assignee / covering delegate /
 *  scope-covering override) all failed. 403 like `PERMISSION_DENIED` —
 *  the row's existence is already known to a caller holding its task id. */
export function approvalNotAssigned(): HttpException {
  return new HttpException(
    {
      code: WORKFLOW_ERROR_CODES.APPROVAL_NOT_ASSIGNED,
      message:
        "the actor is not this task's assignee, a covering delegate, or an override-scope holder for the subject (§7.3)",
    },
    HttpStatus.FORBIDDEN,
  );
}

/** §10.2 verbatim — a non-pending task takes no decision (re-decision
 *  is immutable history), and F-LEAVE-3's foreign reuse (the decision
 *  key already claimed by another task or another decision shape)
 *  lands in the same 409 class. `details.reason` distinguishes them. */
export function approvalTaskState(
  reason: "already-decided" | "not-pending" | "idempotency-key-foreign",
): HttpException {
  return new HttpException(
    {
      code: WORKFLOW_ERROR_CODES.APPROVAL_TASK_STATE,
      message:
        reason === "idempotency-key-foreign"
          ? "this decision idempotency key is already claimed by a different task or decision — a replay must carry the identical shape"
          : "the task is no longer pending — a decided task is immutable history",
      details: { reason },
    },
    HttpStatus.CONFLICT,
  );
}

/** workflow-reporting §6.4 — approval-required subjects fail closed when
 *  no valid published graph can execute. Never auto-approve, bypass, or
 *  silently skip an approval/update node. */
export function workflowDefinitionUnavailable(reason: string): HttpException {
  return new HttpException(
    {
      code: WORKFLOW_ERROR_CODES.WORKFLOW_DEFINITION_UNAVAILABLE,
      message: `the pinned workflow definition cannot execute safely — ${reason}`,
      details: { reason },
    },
    HttpStatus.CONFLICT,
  );
}
