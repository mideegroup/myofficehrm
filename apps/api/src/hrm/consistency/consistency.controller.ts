import type { DataEnvelope } from "@myofficehrm/contracts";
import { Controller, Get, Inject, Query, Req } from "@nestjs/common";

import { RequiresPermissions } from "../../shared/auth/decorators.js";
import {
  resolveRequestId,
  type RequestWithId,
} from "../../shared/request-id/request-id.interceptor.js";
import { listFindingsQuery, parseBody } from "./consistency.dto.js";
import { ConsistencyService } from "./consistency.service.js";

/**
 * P3-T6's S3 surface — `GET /consistency/findings`, the queryable
 * half of `consistency.check` (leave.md §6.4's findings must be
 * admin-visible beyond `scheduled_jobs.last_error`). Read-only by
 * construction: the checker asserts, never repairs — resolution is
 * the sweep/corrective's job, so this controller carries no write
 * routes.
 */
@Controller("consistency")
export class ConsistencyController {
  constructor(
    @Inject(ConsistencyService)
    private readonly consistency: ConsistencyService,
  ) {}

  @RequiresPermissions("consistency:read")
  @Get("findings")
  async listFindings(
    @Query() query: unknown,
    @Req() request: RequestWithId,
  ): Promise<DataEnvelope<unknown>> {
    const q = parseBody(listFindingsQuery, query ?? {});
    return {
      data: await this.consistency.listFindings(q),
      requestId: request.requestId ?? resolveRequestId(request),
    };
  }
}
