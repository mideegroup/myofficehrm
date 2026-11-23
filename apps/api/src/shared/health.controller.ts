import type { DataEnvelope, HealthData } from "@myofficehrm/contracts";
import { Controller, Get, Req } from "@nestjs/common";

import { Public } from "./auth/decorators.js";
import {
  resolveRequestId,
  type RequestWithId,
} from "./request-id/request-id.interceptor.js";

/**
 * Liveness probe — envelope-adjacent success shape with service name +
 * requestId. No DB checks; real readiness probes land in Phase 1.
 * `@Public()` — liveness must never require a session.
 */
@Controller("health")
export class HealthController {
  @Public()
  @Get()
  health(@Req() request: RequestWithId): DataEnvelope<HealthData> {
    return {
      data: { service: "@myofficehrm/api", status: "ok" },
      requestId: request.requestId ?? resolveRequestId(request),
    };
  }
}
