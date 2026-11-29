import type { DataEnvelope } from "@myofficehrm/contracts";
import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import type { Request } from "express";

import { CurrentUser } from "../shared/auth/decorators.js";
import type { AuthPrincipal } from "../shared/auth/principal.js";
import {
  resolveRequestId,
  type RequestWithId,
} from "../shared/request-id/request-id.interceptor.js";
import { WorkflowCoreService } from "../shared/workflows/workflow-core.service.js";
import {
  updateDraftRequestBody,
  type CreateRequestInput,
} from "../hrm/leave/leave.dto.js";
import { LeaveService } from "../hrm/leave/leave.service.js";
import {
  essLeaveBalancesQuery,
  essLeaveCancelBody,
  essLeaveDecisionBody,
  essLeaveRequestBody,
  essLeaveRequestsQuery,
  essTeamBalancesQuery,
  essTeamCalendarQuery,
  parseBody,
  requestMeta,
  uuidParam,
} from "./ess.dto.js";

/**
 * The ESS leave + approvals surface (P3-T7 — spec `13` §1, leave.md
 * §10.2): the self leave rows, the decideable-task inbox + its
 * decision endpoint, and the `team:read` presence views. Thin like
 * every BFF mount — zod at the edge, `LeaveService`/`WorkflowCore`
 * own every gate; `employeeId` binds server-side inside the domain
 * (no client-supplied self is ever honored).
 *
 *   `GET    /bff/v1/leave/balances`        — §10.2's per-eligible-type
 *     entries (zero-materialized included), `available` = the submit
 *     gate's own `deriveAvailable` number.
 *   `GET    /bff/v1/leave/requests`        — own rows, `?status`/
 *     `?period` + cursor page.
 *   `POST   /bff/v1/leave/requests`        — `status` `draft`|
 *     `submitted` (default submitted) → create/direct-submit;
 *     `Idempotency-Key` → F-LEAVE-3 first-mint replay.
 *   `GET    /bff/v1/leave/requests/{id}`   — own detail + bound task
 *     status + attachment descriptor; foreign → 404.
 *   `PATCH  /bff/v1/leave/requests/{id}`   — §8.1's owner-editable
 *     draft edit (create-shape fields only; non-draft → 409
 *     `LEAVE_REQUEST_STATE_INVALID`).
 *   `POST   /bff/v1/leave/requests/{id}/submit` — the saved draft's
 *     promote transition, owner-bound (create `status:"submitted"`
 *     covers create-and-submit; this covers submit-later).
 *   `DELETE /bff/v1/leave/requests/{id}`   — self-cancel; foreign → 404.
 *   `GET    /bff/v1/approvals`             — §7.3's decideable set:
 *     assignee ∪ delegate coverage ∪ `leave:approve` bound ∪ the
 *     parked pool under the same bound; `subject` resolves through
 *     the registry's `resolveSubjectSummary` — no per-type join here.
 *   `POST   /bff/v1/approvals/{id}/decision` — task-bound decide;
 *     `Idempotency-Key` → `decisionIdempotencyKey` (replay answers
 *     the recorded outcome).
 *   `GET    /bff/v1/team/calendar`         — approved day+hour rows
 *     on the `team:read` subtree in `?from&to`.
 *   `GET    /bff/v1/team/balances`         — the subtree's balance
 *     rows in the self-response shape.
 */
@Controller("bff/v1")
export class EssLeaveController {
  constructor(
    @Inject(LeaveService) private readonly leave: LeaveService,
    @Inject(WorkflowCoreService)
    private readonly core: WorkflowCoreService,
  ) {}

  @Get("leave/balances")
  async listBalances(
    @CurrentUser() principal: AuthPrincipal,
    @Query() query: unknown,
    @Req() request: RequestWithId,
  ) {
    const q = parseBody(essLeaveBalancesQuery, query ?? {});
    return this.envelope(
      request,
      await this.leave.listOwnBalances(q, principal),
    );
  }

  @Get("leave/requests")
  async listRequests(
    @CurrentUser() principal: AuthPrincipal,
    @Query() query: unknown,
    @Req() request: RequestWithId,
  ) {
    const q = parseBody(essLeaveRequestsQuery, query ?? {});
    return this.envelope(
      request,
      await this.leave.listOwnRequests(q, principal),
    );
  }

  @Post("leave/requests")
  async createRequest(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: unknown,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Req() request: Request & RequestWithId,
  ) {
    const b = parseBody(essLeaveRequestBody, body ?? {});
    const input: CreateRequestInput = {
      leaveTypeId: b.leaveTypeId,
      startDate: b.startDate,
      endDate: b.endDate,
      ...(b.startHalf === undefined ? {} : { startHalf: b.startHalf }),
      ...(b.endHalf === undefined ? {} : { endHalf: b.endHalf }),
      ...(b.hours === undefined ? {} : { hours: b.hours }),
      ...(b.reason === undefined ? {} : { reason: b.reason }),
      ...(b.attachmentFileObjectId === undefined
        ? {}
        : { attachmentFileObjectId: b.attachmentFileObjectId }),
      ...(b.unit === undefined ? {} : { unit: b.unit }),
      submit: b.status !== "draft",
    };
    return this.envelope(
      request,
      await this.leave.createRequest(input, principal, requestMeta(request), {
        ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
      }),
    );
  }

  @Get("leave/requests/:id")
  async getRequest(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.leave.getOwnRequest(parseBody(uuidParam, id), principal),
    );
  }

  @Patch("leave/requests/:id")
  async updateDraft(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.leave.updateDraftRequest(
        parseBody(uuidParam, id),
        parseBody(updateDraftRequestBody, body ?? {}),
        principal,
        requestMeta(request),
      ),
    );
  }

  @Post("leave/requests/:id/submit")
  async submitRequest(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.leave.submitOwnRequest(
        parseBody(uuidParam, id),
        principal,
        requestMeta(request),
      ),
    );
  }

  @Delete("leave/requests/:id")
  async cancelRequest(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.leave.cancelOwnRequest(
        parseBody(uuidParam, id),
        parseBody(essLeaveCancelBody, body ?? {}),
        principal,
        requestMeta(request),
      ),
    );
  }

  @Get("approvals")
  async listApprovals(
    @CurrentUser() principal: AuthPrincipal,
    @Req() request: RequestWithId,
  ) {
    const tasks = await this.core.listDecideableTasks(principal);
    return this.envelope(request, {
      items: tasks.map((row) => ({
        task: {
          id: row.task.id,
          workflowInstanceId: row.task.workflowInstanceId,
          sequence: row.task.sequence,
          kind: row.task.kind,
          assigneeEmployeeId: row.task.assigneeEmployeeId,
          status: row.task.status,
          decidedBy: row.task.decidedBy,
          decidedAt: row.task.decidedAt?.toISOString() ?? null,
          comment: row.task.comment,
          createdAt: row.task.createdAt.toISOString(),
        },
        subjectType: row.instance.subjectType,
        subject: row.subject,
      })),
    });
  }

  @Post("approvals/:id/decision")
  async decideApproval(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.leave.decideApproval(
        parseBody(uuidParam, id),
        parseBody(essLeaveDecisionBody, body ?? {}),
        principal,
        requestMeta(request),
        { ...(idempotencyKey === undefined ? {} : { idempotencyKey }) },
      ),
    );
  }

  @Get("team/calendar")
  async teamCalendar(
    @CurrentUser() principal: AuthPrincipal,
    @Query() query: unknown,
    @Req() request: RequestWithId,
  ) {
    const q = parseBody(essTeamCalendarQuery, query ?? {});
    return this.envelope(
      request,
      await this.leave.listTeamCalendar(q, principal),
    );
  }

  @Get("team/balances")
  async teamBalances(
    @CurrentUser() principal: AuthPrincipal,
    @Query() query: unknown,
    @Req() request: RequestWithId,
  ) {
    const q = parseBody(essTeamBalancesQuery, query ?? {});
    return this.envelope(
      request,
      await this.leave.listTeamBalances(q, principal),
    );
  }

  private envelope<T>(request: RequestWithId, result: T): DataEnvelope<T> {
    return { data: result, requestId: resolveRequestId(request) };
  }
}
