import { z } from "zod";

import type { WorkflowFactDefinition } from "./workflow-conditions.js";
import type {
  WorkflowAssigneeSourceType,
  WorkflowDeliveryMode,
  WorkflowRecipientSourceType,
} from "./workflow-definitions.js";

export type WorkflowFactProjection = Readonly<
  Record<string, WorkflowFactDefinition>
>;

/** The declarative half of a trigger registration. Runtime extraction and
 *  delivery are P5-T3 machinery; validation only needs to know which event
 *  types are bound and which trigger-event facts the binding projects. */
export type WorkflowTriggerEventRegistration = {
  eventType: string;
  factProjection: WorkflowFactProjection;
};

export type WorkflowUpdateTargetRegistration = {
  /** Code-owned literal grammar for the capability value — the same closed
   *  zod-registry posture as dashboard widget props. `z.null()` is the honest
   *  shape for command-style capabilities that take no configured payload. */
  valueSchema: z.ZodType<unknown>;
  /** Set when the target COMMITS terminal subject state — e.g. the leave
   *  approval application flips the request, deducts the balance, moves the
   *  employee's presence edge, and queues the decision event. A graph may
   *  then only route this update's node to `complete` terminals carrying
   *  this outcome, and may never reach another human wait afterwards: a
   *  downstream `reject` would leave contradictory committed effects (the
   *  employee stays on leave; both decision events fire). */
  terminalOutcome?: "approved" | "completed";
};

/** Validation-facing subject binding. This is deliberately only declarative
 *  registry data: resolvers, DB access, and runtime behavior remain outside
 *  the pure schemas package. */
export type WorkflowSubjectRegistration = {
  subjectType: string;
  type: string;
  approvalRequired: boolean;
  deliveries: readonly WorkflowDeliveryMode[];
  events: readonly WorkflowTriggerEventRegistration[];
  factProjection: WorkflowFactProjection;
  updateTargets: Readonly<Record<string, WorkflowUpdateTargetRegistration>>;
  assigneeSources: readonly WorkflowAssigneeSourceType[];
  recipientSources: readonly WorkflowRecipientSourceType[];
};

/** Everything publish validation may consult. The service layer injects the
 *  current code/tenant snapshot; the pure validator never reaches outward. */
export type WorkflowValidationRegistry = {
  subjects: readonly WorkflowSubjectRegistration[];
  permissionKeys: readonly string[];
  notificationTemplateKeys: readonly string[];
  /** Tenant-local live employee ids used for `employee` assignee/recipient
   *  references. Required so the caller cannot confuse "no live employees"
   *  with a forgotten snapshot: pass the current snapshot every time, and
   *  an explicit empty array stays fail-closed for every such reference. */
  liveEmployeeIds: readonly string[];
};

/** workflow-reporting §4.4's exact initial `leave.request` projection.
 *  Sensitive free text — notably `reason` — is deliberately absent. */
export const LEAVE_REQUEST_CONDITION_FACTS = {
  subjectEmployeeId: { type: "uuid" },
  requesterUserId: { type: "uuid", nullable: true },
  leaveTypeId: { type: "uuid" },
  leaveTypeCode: { type: "string" },
  leaveTypeUnit: { type: "string" },
  unit: { type: "string" },
  amount: { type: "number", nullable: true },
  hours: { type: "number", nullable: true },
  startDate: { type: "date" },
  endDate: { type: "date" },
  startHalf: { type: "boolean", nullable: true },
  endHalf: { type: "boolean", nullable: true },
  requiresAttachment: { type: "boolean" },
  hasAttachment: { type: "boolean" },
  managerEmployeeId: { type: "uuid", nullable: true },
} as const satisfies WorkflowFactProjection;

export const LEAVE_REQUEST_WORKFLOW_SUBJECT = {
  subjectType: "leaveRequest",
  type: "leave.request",
  approvalRequired: true,
  deliveries: ["transactional"],
  events: [{ eventType: "leave.requested", factProjection: {} }],
  factProjection: LEAVE_REQUEST_CONDITION_FACTS,
  updateTargets: {
    "leave.request.apply-approval": {
      valueSchema: z.null(),
      terminalOutcome: "approved",
    },
  },
  assigneeSources: ["subject-manager", "employee", "permission"],
  recipientSources: [
    "requester",
    "assignee",
    "employee",
    "permission",
    "delegates",
  ],
} as const satisfies WorkflowSubjectRegistration;

export const WORKFLOW_SUBJECT_REGISTRY = [
  LEAVE_REQUEST_WORKFLOW_SUBJECT,
] as const;
