import type { DataEnvelope, HealthData } from "@myofficehrm/contracts";
import { Controller, Get, Req } from "@nestjs/common";

import { PlatformScope, Public } from "./auth/decorators.js";
import {
  resolveRequestId,
  type RequestWithId,
} from "./request-id/request-id.interceptor.js";

/**
 * Liveness probe — envelope-adjacent success shape with service name +
 * requestId. No DB checks; real readiness probes land in Phase 1.
 * `@PlatformScope()` + `@Public()` — liveness must never require a
 * session OR a resolvable tenant (it is the pre-provisioning install
 * readiness signal).
 */
@PlatformScope()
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
