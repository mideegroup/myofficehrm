import type { NestMiddleware } from "@nestjs/common";
import { Inject, Injectable, Logger } from "@nestjs/common";
import type { NextFunction, Request, Response } from "express";

import { AuthTokenService } from "../auth/auth.tokens.js";
import { unauthenticated } from "../auth/errors.js";
import {
  TENANT_RESOLUTION_FAILED,
  TenantContext,
  type TenantContextValue,
} from "./tenant-context.js";
import { TenantResolver } from "./tenant-resolver.js";

/**
 * Headers a client could use to spoof tenant identity. Resolution is
 * server-side only (`00` §3) — these are never read as a resolution
 * source; their presence is logged as a probe attempt and otherwise has
 * no effect. Body ids are never sources either.
 */
const SPOOFED_TENANT_HEADERS = [
  "x-tenant-id",
  "x-tenant",
  "x-tenant-slug",
] as const;

/**
 * Runs the request's tenant resolution and `run()`s the resulting
 * context over the rest of the pipeline (adr/0004 as amended by
 * adr/0008). Sources — server-side only:
 *
 *  1. host config — `TENANT_FIXED_ID` / `TENANT_HOST_MAP` / subdomain;
 *  2. the `tid` of a VERIFIED `aud=tenant` bearer (minted by
 *     `select-tenant` after the authoritative membership check) — the
 *     hosted single-origin source (`source: "token"`). A raw file
 *     download carries its own server-signed, tenant-bound
 *     `file-content` token in `?token=` (no bearer exists on a link
 *     click) and resolves the same way.
 *
 * If host and token both resolve they MUST agree — otherwise 401, fail
 * closed. With no source the request runs WITHOUT tenant context:
 * `@PlatformScope()` routes (login, select-tenant, …) need none, and the
 * guard fails every tenant route closed (`TENANT_UNRESOLVED` when a
 * source matched an inactive tenant, 401 otherwise). Registered for all
 * routes except `/health` + `/setup/*` by `AppModule`.
 */
@Injectable()
export class TenantResolutionMiddleware implements NestMiddleware {
  private readonly logger = new Logger(TenantResolutionMiddleware.name);

  constructor(
    @Inject(TenantResolver) private readonly resolver: TenantResolver,
    @Inject(TenantContext) private readonly context: TenantContext,
    @Inject(AuthTokenService) private readonly tokens: AuthTokenService,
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
      const tokenTid = await this.tokenTenant(request);
      const host = await this.resolver.resolveHost(request.headers.host);

      if (host.status === "resolved") {
        if (tokenTid !== undefined && tokenTid !== host.value.tenantId) {
          this.logger.warn(
            "host-resolved tenant and tenant-token tid disagree — rejecting",
          );
          next(
            unauthenticated(
              "Token tenant does not match this deployment context",
            ),
          );
          return;
        }
        this.context.run(host.value, () => next());
        return;
      }

      let resolved: TenantContextValue | undefined;
      if (tokenTid !== undefined) {
        resolved = await this.resolver.resolveTokenTenant(tokenTid);
      }
      if (resolved !== undefined) {
        this.context.run(resolved, () => next());
        return;
      }
      if (host.status === "unresolved" || tokenTid !== undefined) {
        (request as unknown as Record<symbol, unknown>)[
          TENANT_RESOLUTION_FAILED
        ] = true;
      }
      next();
    } catch (error) {
      next(error as Error);
    }
  }

  /** The `tid` of a verified tenant-bound token, or `undefined` — a
   *  missing/invalid/platform-audience bearer is simply no source (the
   *  guard rejects it on tenant routes). */
  private async tokenTenant(request: Request): Promise<string | undefined> {
    const header = request.headers["authorization"];
    if (typeof header === "string" && header.startsWith("Bearer ")) {
      try {
        return (
          await this.tokens.verifyTenantAccessToken(header.slice(7).trim())
        ).tid;
      } catch {
        return undefined;
      }
    }
    const fileToken = request.query?.["token"];
    if (
      typeof fileToken === "string" &&
      /\/files\/[^/]+\/content$/.test(request.path ?? "")
    ) {
      try {
        return (await this.tokens.verifyFileToken(fileToken)).tid;
      } catch {
        return undefined;
      }
    }
    return undefined;
  }
}
