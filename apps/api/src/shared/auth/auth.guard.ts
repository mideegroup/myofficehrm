import type { CanActivate, ExecutionContext } from "@nestjs/common";
import { Inject, Injectable, Logger } from "@nestjs/common";
import { Reflector } from "@nestjs/core";

import type { SessionId, TenantId, UserId } from "@myofficehrm/types";

import { TenantContext } from "../tenancy/tenant-context.js";
import { AuthRepository } from "./auth.repository.js";
import { AuthTokenService } from "./auth.tokens.js";
import { PUBLIC_ROUTE_KEY, REQUIRED_PERMISSIONS_KEY } from "./decorators.js";
import { permissionDenied, unauthenticated } from "./errors.js";
import type { AuthPrincipal, AuthedRequest } from "./principal.js";

/**
 * The enforcement mechanism (spec `07` §2, `00` §3 — "server-side
 * enforcement on every protected operation", never UI-hiding):
 * registered globally via `APP_GUARD` so every route is protected
 * unless it opts out with `@Public()` — fail-closed by default.
 *
 * Flow per request:
 *   1. `@Public()` → allow (tenant context still resolved upstream).
 *   2. `Authorization: Bearer <access JWT>` → verify signature/expiry
 *      (adr/0006 — HS256, `sub`/`sid`/`tid` claims).
 *   3. `tid` must equal the resolved tenant context — a token minted
 *      under tenant A is meaningless under B (RLS would also refuse,
 *      this check is explicit + cheap).
 *   4. `AuthRepository.loadPrincipal(sid)` — session live (not revoked,
 *      not expired) + user `active` + resolved `resource:action` set +
 *      policy expiry — all inside `withTenant()`. A revoked session's
 *      JWT dies immediately (15-min access TTL is the upper bound, not
 *      the revocation latency).
 *   5. `@RequiresPermissions(...)` → the resolved set must contain
 *      every key → else 403 `PERMISSION_DENIED`.
 *
 * The guard runs AFTER `TenantResolutionMiddleware` — `context.require()`
 * is safe on every non-excluded route (`/health` is `@Public` anyway).
 */
@Injectable()
export class AuthGuard implements CanActivate {
  private readonly logger = new Logger(AuthGuard.name);

  constructor(
    // Explicit token — the codebase's DI style is @Inject everywhere;
    // design-metadata params break under esbuild-driven entrypoints
    // (tsx CLIs — `pnpm api audit`) where emitDecoratorMetadata is absent.
    @Inject(Reflector)
    private readonly reflector: Reflector,
    @Inject(AuthTokenService)
    private readonly tokens: AuthTokenService,
    @Inject(AuthRepository)
    private readonly repository: AuthRepository,
    @Inject(TenantContext)
    private readonly context: TenantContext,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(
      PUBLIC_ROUTE_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (isPublic === true) return true;

    const request = context.switchToHttp().getRequest<AuthedRequest>();
    const token = bearerToken(request.headers["authorization"]);
    if (token === undefined) {
      throw unauthenticated("Missing bearer access token");
    }

    let claims;
    try {
      claims = await this.tokens.verifyAccessToken(token);
    } catch {
      throw unauthenticated("Invalid or expired access token");
    }

    const { tenantId } = this.context.require();
    if (claims.tid !== tenantId) {
      this.logger.warn("access token presented under a foreign tenant context");
      throw unauthenticated(
        "Token tenant does not match this deployment context",
      );
    }

    const loaded = await this.repository.loadPrincipal(claims.sid);
    if (loaded === undefined) {
      throw unauthenticated("Session expired or revoked");
    }

    const required =
      this.reflector.getAllAndOverride<string[]>(REQUIRED_PERMISSIONS_KEY, [
        context.getHandler(),
        context.getClass(),
      ]) ?? [];
    const granted = new Set(loaded.permissions);
    const missing = required.filter((key) => !granted.has(key));
    if (missing.length > 0) {
      throw permissionDenied(missing);
    }

    const principal: AuthPrincipal = {
      userId: loaded.user.id as UserId,
      sessionId: loaded.session.id as SessionId,
      tenantId: tenantId as TenantId,
      user: {
        email: loaded.user.email,
        displayName: loaded.user.displayName,
        status: loaded.user.status,
        emailVerified: loaded.user.emailVerifiedAt !== null,
        mfaEnabled: loaded.user.mfaEnabled,
        passwordChangeRequired: loaded.passwordChangeRequired,
      },
      permissions: granted,
      roles: new Set(loaded.roles),
      scope: { grants: loaded.grants },
    };
    request.authPrincipal = principal;
    return true;
  }
}

function bearerToken(header: string | undefined): string | undefined {
  if (header === undefined) return undefined;
  const [scheme, value] = header.split(" ");
  if (scheme !== "Bearer" || value === undefined || value === "") {
    return undefined;
  }
  return value;
}
