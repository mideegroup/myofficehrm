import type { NestMiddleware } from "@nestjs/common";
import { Inject, Injectable, Logger } from "@nestjs/common";
import type { NextFunction, Request, Response } from "express";

import { TenantContext } from "./tenant-context.js";
import { TenantResolver } from "./tenant-resolver.js";

/**
 * Headers a client could use to spoof tenant identity. Resolution is
 * server-side only (`00` §3) — these are never read as a resolution
 * source; their presence is logged as a probe attempt and otherwise has
 * no effect.
 */
const SPOOFED_TENANT_HEADERS = [
  "x-tenant-id",
  "x-tenant",
  "x-tenant-slug",
] as const;

/**
 * Runs the request's tenant resolution and `run()`s the resulting
 * context over the rest of the pipeline (adr/0004). Registered for all
 * routes except `/health` by `AppModule` — the resolver's
 * `TenantUnresolvedError` exits through `CanonExceptionFilter` as the
 * canon envelope, so an unresolvable tenant fails closed before any
 * handler executes.
 */
@Injectable()
export class TenantResolutionMiddleware implements NestMiddleware {
  private readonly logger = new Logger(TenantResolutionMiddleware.name);

  constructor(
    @Inject(TenantResolver) private readonly resolver: TenantResolver,
    @Inject(TenantContext) private readonly context: TenantContext,
  ) {}

  async use(
    request: Request,
    _response: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      for (const header of SPOOFED_TENANT_HEADERS) {
        if (request.headers[header] !== undefined) {
          this.logger.warn(
            `ignoring browser-supplied tenant header ${header} — resolution is server-side only`,
          );
        }
      }
      const resolved = await this.resolver.resolve(request.headers.host);
      this.context.run(resolved, () => next());
    } catch (error) {
      next(error as Error);
    }
  }
}
