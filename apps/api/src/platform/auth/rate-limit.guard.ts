import type { CanActivate, ExecutionContext } from "@nestjs/common";
import { Inject, Injectable } from "@nestjs/common";
import type { Request, Response } from "express";

import { rateLimited } from "../../shared/auth/errors.js";
import { AuthRateLimitService } from "./rate-limit.service.js";

/**
 * Route-level rate limit (see `AuthRateLimitService` for the
 * mechanism). Keyed `route × client-ip` — a brute-force against one
 * account must not throttle the whole route, and one IP can't sit on
 * the login endpoint indefinitely.
 *
 * On limit: 429 `RATE_LIMITED` + `Retry-After` + `X-RateLimit-*`
 * headers — the response tells an honest client when to retry without
 * leaking which account (if any) the attempts targeted.
 *
 * Applied via `@UseGuards(AuthRateLimitGuard)` on the credential routes
 * — NOT globally, so ordinary API traffic never pays the counter.
 */
@Injectable()
export class AuthRateLimitGuard implements CanActivate {
  constructor(
    @Inject(AuthRateLimitService)
    private readonly limiter: AuthRateLimitService,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const http = context.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();

    const key = `${request.route?.path ?? request.path}|${clientIp(request)}`;
    const retryAfter = this.limiter.hit(key);
    if (retryAfter === undefined) return true;

    response.setHeader("Retry-After", String(retryAfter));
    throw rateLimited(retryAfter);
  }
}

export function clientIp(request: Request): string {
  // `request.ip` only — Express resolves X-Forwarded-For into it when
  // `trust proxy` is configured (TRUST_PROXY env; SaaS behind an LB).
  // Reading the header here unconditionally would let a direct-connect
  // client mint a fresh bucket per request and bypass the limit.
  return request.ip ?? "unknown";
}
