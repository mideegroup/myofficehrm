import {
  Body,
  Controller,
  Get,
  Headers,
  Inject,
  Post,
  Req,
} from "@nestjs/common";
import type { Request } from "express";

import { PlatformScope, Public } from "../../shared/auth/decorators.js";
import { rateLimited } from "../../shared/auth/errors.js";
import {
  resolveRequestId,
  type RequestWithId,
} from "../../shared/request-id/request-id.interceptor.js";
import { provisioningFailed, provisioningInProgress } from "./errors.js";
import { parseSetupBody, provisionBody } from "./provisioning.dto.js";
import { ProvisioningService } from "./provisioning.service.js";
import { SetupRateLimitService } from "./setup-rate-limit.service.js";

/**
 * The setup-wizard seam (spec 14 §1–2 — "the wizard IS the provisioning
 * flow"; P1-T9 lands the UI later, so these routes ARE the contract the
 * wizard will drive):
 *
 *   GET  /setup/status    — first-run discovery: is provisioning still
 *                           open (no tenant exists yet — `provisioning`
 *                           counts) and is an operator token required?
 *   POST /setup/provision — run (or resume/converge) the canonical job.
 *
 * Both routes are tenant-resolution-EXEMPT (app.module excludes them
 * from TenantResolutionMiddleware): a fresh deployment has no tenant to
 * resolve. `@PlatformScope()` + `@Public()` + the service's own
 * first-run/operator gate are the guard — an always-open unauthenticated
 * provisioner is a defect.
 */
@PlatformScope()
@Controller("setup")
export class SetupController {
  constructor(
    @Inject(ProvisioningService)
    private readonly provisioning: ProvisioningService,
    @Inject(SetupRateLimitService)
    private readonly rateLimit: SetupRateLimitService,
  ) {}

  @Public()
  @Get("status")
  async status(@Req() request: Request) {
    this.limit("status", request);
    return {
      data: await this.provisioning.setupStatus(),
      requestId: requestIdOf(request),
    };
  }

  @Public()
  @Post("provision")
  async provision(
    @Body() body: unknown,
    @Req() request: Request,
    @Headers("x-setup-token") setupToken?: string,
  ) {
    this.limit("provision", request);
    const parsed = parseSetupBody(provisionBody, body);
    const result = await this.provisioning.provision({ ...parsed, setupToken });
    if (result.outcome === "in-progress") {
      throw provisioningInProgress(result.tenantId);
    }
    if (result.outcome === "failed") {
      throw provisioningFailed(
        result.tenantId,
        result.failedStep,
        result.error,
      );
    }
    return { data: result, requestId: requestIdOf(request) };
  }

  private limit(route: string, request: Request): void {
    const retryAfter = this.rateLimit.hit(
      `${route}|${request.ip ?? "unknown"}`,
    );
    if (retryAfter !== undefined) throw rateLimited(retryAfter);
  }
}

function requestIdOf(request: RequestWithId): string {
  return request.requestId ?? resolveRequestId(request);
}
