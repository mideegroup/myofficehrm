/**
 * workflow-reporting §16.2/§17.2 — the code-owned public webhook event
 * registry. Subscriptions name exact members of this list; there is no `*`
 * wildcard. `workflow.notification.requested` is deliberately absent: it is
 * the internal notification handoff, not a tenant integration event.
 *
 * The list carries both the events the workflow-reporting spec names and the
 * domain events already committed to the canonical outbox by earlier phases.
 * New public events register here in the same change that emits them.
 */
export const PUBLIC_WEBHOOK_EVENT_TYPES = [
  // People / lifecycle events already on the canonical outbox.
  "employee.created",
  "employee.updated",
  "employee.hired",
  "employee.promoted",
  "employee.transferred",
  "employee.resigned",
  "employee.terminated",
  "employee.deleted",
  // Leave domain events.
  "leave.requested",
  "leave.approved",
  "leave.rejected",
  "leave.cancelled",
  "leave.adjusted",
  "leave.entitlement.posted",
  "leave.onleave.started",
  "leave.onleave.ended",
  // Document expiry sweep.
  "document.expiring",
  // Workflow runtime — §17.2's public set. Reminder/timeout/escalation are
  // emitted today; decided/completed/cancelled are registered integration
  // vocabulary as their emission seams land.
  "workflow.instance.started",
  "workflow.instance.completed",
  "workflow.instance.rejected",
  "workflow.instance.cancelled",
  "workflow.task.assigned",
  "workflow.task.decided",
  "workflow.task.completed",
  "workflow.task.reminded",
  "workflow.task.timed-out",
  "workflow.task.escalated",
  // Report export completion/failure — §17.2 exposes these terminal
  // integration events, not execution-inspection bookkeeping.
  "report.export.completed",
  "report.export.failed",
] as const;

export type PublicWebhookEventType =
  (typeof PUBLIC_WEBHOOK_EVENT_TYPES)[number];

const EVENT_SET: ReadonlySet<string> = new Set(PUBLIC_WEBHOOK_EVENT_TYPES);

export function isPublicWebhookEventType(
  value: string,
): value is PublicWebhookEventType {
  return EVENT_SET.has(value);
}
