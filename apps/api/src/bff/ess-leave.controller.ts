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
  UploadedFile,
  UseInterceptors,
} from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import type { Request } from "express";

import { CurrentUser } from "../shared/auth/decorators.js";
import type { AuthPrincipal } from "../shared/auth/principal.js";
import { validationFailed } from "../shared/auth/errors.js";
import type { StoredUpload } from "../shared/documents/upload-storage.engine.js";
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
 *   `POST   /bff/v1/leave/requests/attachments`        — §11's upload
 *     mount under the BFF namespace (P3-T9): delegates to the same
 *     `uploadAttachment` leg the admin route mounts — any
 *     authenticated principal may stage a bare FileObject (the file
 *     claims nothing until a request references it). ESS pages stay
 *     `/bff/v1`-only; reaching the admin mount would break the
 *     thin-client boundary.
 *   `POST   /bff/v1/leave/requests/{id}/attachment/download` — the
 *     §11 signed-serve issue: owner + approver + read-covered axes
 *     evaluated inside `issueRequestAttachment`.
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

  /** §11's upload mount — the shared multer engine streams bytes into
   *  storage before this runs; the service mints the bare FileObject.
   *  Mounted under `/bff/v1` (P3-T9) so the ESS form stays inside the
   *  thin-client boundary — same leg the admin route exposes. */
  @Post("leave/requests/attachments")
  @UseInterceptors(FileInterceptor("file"))
  async uploadAttachment(
    @CurrentUser() principal: AuthPrincipal,
    @UploadedFile() file: StoredUpload | undefined,
    @Req() request: Request & RequestWithId,
  ) {
    if (file === undefined) {
      throw validationFailed([
        { path: "file", message: "a `file` multipart part is required" },
      ]);
    }
    return this.envelope(
      request,
      await this.leave.uploadAttachment(file, principal, requestMeta(request)),
    );
  }

  @Post("leave/requests/:id/attachment/download")
  async issueRequestAttachment(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.leave.issueRequestAttachment(
        parseBody(uuidParam, id),
        principal,
        requestMeta(request),
      ),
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
    const taskId = parseBody(uuidParam, id);
    const input = parseBody(essLeaveDecisionBody, body ?? {});
    const idem = {
      ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
    };
    const joined = await this.core.findTaskWithInstance(taskId);
    // Leave keeps its shipped subject projection verbatim (no v1 shape
    // break); every other registry subject decides through the generic
    // workflow core. The inbox itself stays projection-only and carries no
    // subject-specific branching.
    if (joined?.instance.subjectType === "leaveRequest") {
      return this.envelope(
        request,
        await this.leave.decideApproval(
          taskId,
          input,
          principal,
          requestMeta(request),
          idem,
        ),
      );
    }
    const outcome = await this.core.decideApprovalTaskForActor(taskId, {
      decision: input.decision,
      comment: input.comment ?? null,
      actor: principal,
      meta: requestMeta(request),
      ...idem,
    });
    // Non-leave subjects are new contract surface, so their decision row
    // projects through the generic task shape. The member name remains
    // "item"; leave keeps its shipped request projection above unchanged.
    return this.envelope(request, {
      item: outcome.task,
      instance: outcome.instance,
      subjectType: joined!.instance.subjectType,
    });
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
