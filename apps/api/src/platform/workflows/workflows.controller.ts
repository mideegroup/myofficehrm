import type { DataEnvelope } from "@myofficehrm/contracts";
import { Controller, Get, Inject, Param, Req } from "@nestjs/common";

import { CurrentUser } from "../../shared/auth/decorators.js";
import type { AuthPrincipal } from "../../shared/auth/principal.js";
import {
  resolveRequestId,
  type RequestWithId,
} from "../../shared/request-id/request-id.interceptor.js";
import { parseBody } from "../auth/auth.dto.js";
import { WorkflowCoreService } from "../../shared/workflows/workflow-core.service.js";

import {
  toWorkflowInstanceDto,
  toWorkflowTaskDto,
  uuidParam,
} from "./workflows.dto.js";

/**
 * The workflow inspection surface (P3-T4 — leave.md §10.1's
 * `GET /workflow/instances/:id` (+ tasks) row): read-only admin
 * inspection of the approval core. Thin delegation to the shared
 * engine — the module home carries routes + wire mapping; mint/
 * decide/cancel live in `shared/workflows/` where every domain
 * bucket's write tx can reach them (`hrm → platform` is
 * lint-denied).
 *
 * Route posture — tenant-resolved + authenticated by the global
 * guards. NO flat `@RequiresPermissions`: the read gate is an OR the
 * decorator can't express — `requestedBy` = the caller (the own-
 * record axis) OR the subject employee covered by the binding's
 * `readPermission` scope — answered inside the core; anything else
 * is 404 (the anti-leak precedent, never a 403 existence proof).
 */
@Controller("workflow")
export class WorkflowsController {
  constructor(
    @Inject(WorkflowCoreService) private readonly core: WorkflowCoreService,
  ) {}

  @Get("instances/:id")
  async getInstance(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    const { instance, tasks } = await this.core.getInstance(
      principal,
      parseBody(uuidParam, id),
    );
    return {
      data: {
        item: toWorkflowInstanceDto(instance),
        tasks: tasks.map(toWorkflowTaskDto),
      },
      requestId: resolveRequestId(request),
    } satisfies DataEnvelope<{
      item: ReturnType<typeof toWorkflowInstanceDto>;
      tasks: ReturnType<typeof toWorkflowTaskDto>[];
    }>;
  }
}
