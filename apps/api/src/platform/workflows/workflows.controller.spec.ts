import "reflect-metadata";

import { randomUUID } from "node:crypto";

import { HttpException } from "@nestjs/common";
import { describe, expect, it } from "vitest";

import type { SessionId, TenantId, UserId } from "@myofficehrm/types";

import type { AuthPrincipal } from "../../shared/auth/principal.js";
import type { RequestWithId } from "../../shared/request-id/request-id.interceptor.js";
import type { WorkflowAdminService } from "../../shared/workflows/workflow-admin.service.js";
import type { WorkflowCoreService } from "../../shared/workflows/workflow-core.service.js";

import { WorkflowsController } from "./workflows.controller.js";

/**
 * The inspection controller's wire-mapping unit spec — non-DB by
 * design: `getInstance` exercises `parseBody`'s uuid gate (a bad id
 * answers canon `VALIDATION_FAILED`, never a leaked row), the row→DTO
 * serialization (dates → ISO strings), the `{data,requestId}` envelope,
 * and error passthrough (the core's 404 anti-leak answer propagates
 * verbatim). The §7.3 authorization paths are covered where they live —
 * the DB-gated `workflows.integration.spec.ts`; HTTP-level coverage is
 * the `tooling/e2e` lane's convention repo-wide (no api spec runs a
 * supertest server).
 */

const INSTANCE_ROW = {
  id: randomUUID(),
  tenantId: randomUUID(),
  type: "spec.request",
  workflowDefinitionId: null,
  workflowVersionId: null,
  currentNodeId: null,
  context: {},
  subjectType: "specRequest",
  subjectId: randomUUID(),
  requestedBy: randomUUID(),
  status: "pending",
  rowversion: 1,
  createdAt: new Date("2026-11-29T10:00:00.000Z"),
  updatedAt: new Date("2026-11-29T10:00:00.000Z"),
  completedAt: null,
  createdBy: randomUUID(),
  updatedBy: null,
  deletedBy: null,
  deletedAt: null,
  purgedAt: null,
};

const TASK_ROW = {
  id: randomUUID(),
  tenantId: INSTANCE_ROW.tenantId,
  workflowInstanceId: INSTANCE_ROW.id,
  workflowNodeId: null,
  sequence: 1,
  kind: "approval",
  title: null,
  instructions: null,
  assigneeEmployeeId: null,
  dueAt: null,
  reminderDueAt: null,
  timeoutDueAt: null,
  remindedAt: null,
  timedOutAt: null,
  escalatedAt: null,
  escalationTarget: null,
  escalatedToEmployeeId: null,
  completedBy: null,
  completedAt: null,
  status: "pending",
  rowversion: 1,
  decidedBy: null,
  decidedAt: null,
  comment: null,
  decisionIdempotencyKey: null,
  createdAt: new Date("2026-11-29T10:00:00.000Z"),
  updatedAt: new Date("2026-11-29T10:00:00.000Z"),
  createdBy: null,
  updatedBy: null,
  deletedBy: null,
  deletedAt: null,
  purgedAt: null,
};

function principal(): AuthPrincipal {
  return {
    userId: randomUUID() as UserId,
    accountId: "00000000-0000-4000-8000-00000000acc1",
    tenantSessionId: randomUUID() as SessionId,
    platformSessionId: "00000000-0000-4000-8000-00000000a5e1",
    tenantId: randomUUID() as TenantId,
    user: {
      email: "w@x.invalid",
      displayName: "W",
      status: "active",
      emailVerified: true,
      mfaEnabled: false,
      passwordChangeRequired: false,
    },
    permissions: new Set(),
    roles: new Set(),
    scope: { grants: [] },
  };
}

/** A request carrying a safe inbound request id — `resolveRequestId`
 *  echoes it verbatim. */
function request(id = "req-spec-fixed"): RequestWithId {
  return { get: () => id } as unknown as RequestWithId;
}

function controller(
  getInstance: WorkflowCoreService["getInstance"],
): WorkflowsController {
  return new WorkflowsController(
    { getInstance } as WorkflowCoreService,
    {} as WorkflowAdminService,
  );
}

describe("workflows.controller — GET /workflow/instances/:id wire mapping", () => {
  it("maps instance+tasks into the canon envelope — dates ISO, requestId echoed", async () => {
    let seenId: string | undefined;
    const c = controller(async (_actor, id) => {
      seenId = id;
      return {
        instance: { ...INSTANCE_ROW },
        tasks: [{ ...TASK_ROW }],
      };
    });
    const out = await c.getInstance(
      principal(),
      INSTANCE_ROW.id.toUpperCase(),
      request(),
    );
    // uuidParam lowercases before the core sees it.
    expect(seenId).toBe(INSTANCE_ROW.id);
    expect(out.requestId).toBe("req-spec-fixed");
    expect(out.data.item.id).toBe(INSTANCE_ROW.id);
    expect(out.data.item.createdAt).toBe("2026-11-29T10:00:00.000Z");
    expect(out.data.item.workflowDefinitionId).toBeNull();
    expect(out.data.item.completedAt).toBeNull();
    expect(out.data.tasks).toHaveLength(1);
    expect(out.data.tasks[0]?.sequence).toBe(1);
    expect(out.data.tasks[0]?.assigneeEmployeeId).toBeNull();
    expect(out.data.tasks[0]?.decidedAt).toBeNull();
  });

  it("a malformed id answers canon VALIDATION_FAILED — the uuid gate runs before the core", async () => {
    const c = controller(() => {
      throw new Error("must not be reached — the param gate precedes");
    });
    const err = await c
      .getInstance(principal(), "not-a-uuid", request())
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(HttpException);
    expect((err as HttpException).getStatus()).toBe(422);
    const body = (err as HttpException).getResponse() as {
      code?: string;
    };
    expect(body.code).toBe("VALIDATION_FAILED");
  });

  it("the core's 404 propagates verbatim — the anti-leak answer is never re-mapped", async () => {
    const notFound = new HttpException(
      { code: "NOT_FOUND", message: "WorkflowInstance not found" },
      404,
    );
    const c = controller(() => Promise.reject(notFound));
    const err = await c
      .getInstance(principal(), INSTANCE_ROW.id, request())
      .catch((e: unknown) => e);
    expect(err).toBe(notFound);
  });
});
