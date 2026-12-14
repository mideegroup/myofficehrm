import type { CanActivate, ExecutionContext } from "@nestjs/common";
import { Inject, Injectable, Logger, Optional } from "@nestjs/common";
import { Reflector } from "@nestjs/core";

import type { SessionId, TenantId, UserId } from "@myofficehrm/types";

import {
  TENANT_RESOLUTION_FAILED,
  TenantContext,
} from "../tenancy/tenant-context.js";
import { TenantUnresolvedError } from "../tenancy/tenant-resolver.js";
import {
  PLATFORM_SESSION_DIRECTORY,
  type PlatformSessionDirectory,
} from "./account-ports.js";
import { AuthRepository } from "./auth.repository.js";
import { AuthTokenService } from "./auth.tokens.js";
import {
  PLATFORM_SCOPE_KEY,
  PUBLIC_ROUTE_KEY,
  REQUIRED_PERMISSIONS_KEY,
} from "./decorators.js";
import { permissionDenied, unauthenticated } from "./errors.js";
import { passwordChangeRequired } from "./password-policy.js";
import type { AuthPrincipal, AuthedRequest } from "./principal.js";

/**
 * The enforcement mechanism (spec `07` §2, `00` §3 — "server-side
 * enforcement on every protected operation", never UI-hiding):
 * registered globally via `APP_GUARD` so every route is protected
 * unless it opts out with `@Public()` — fail-closed by default.
 *
 * Two audiences, never interchangeable (adr/0008):
 *
 * `@PlatformScope()` routes — `aud=platform` only:
 *   1. verify the bearer as a platform token (any other audience → 401);
 *   2. the platform session (`psid`) is live through the
 *      PLATFORM_SESSION_DIRECTORY port (catalog/ implements it — shared/
 *      never imports the platform executor);
 *   3. attach the `PlatformPrincipal`. `@Public()` platform routes skip
 *      the requirement but still attach a valid platform principal.
 *
 * Tenant routes (the default) — `aud=tenant` only:
 *   1. verify the bearer as a tenant token (a platform token → 401);
 *   2. `tid` must equal the resolved tenant context (host or token —
 *      the middleware already failed closed on host/token disagreement);
 *   3. the parent platform session (`psid`) is live and belongs to the
 *      token's Account — global sign-out / password change / Account
 *      disable kill every tenant session here;
 *   4. `AuthRepository.loadPrincipal` inside `withTenant()` — the tenant
 *      session live (not revoked/expired/idle-expired, throttled touch)
 *      and bound to exactly this principal + psid; the principal
 *      `active`, interactive, still bound to the Account; then
 *      permissions/roles/grants + the tenant SecurityPolicy;
 *   5. `@RequiresPermissions(...)` → else 403 `PERMISSION_DENIED`.
 *
 * The directory is `@Optional()` only so DB-gated specs that boot
 * SharedModule without CatalogModule can construct the guard; when it
 * is absent every authenticated request fails CLOSED (401).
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
    @Optional()
    @Inject(PLATFORM_SESSION_DIRECTORY)
    private readonly sessions?: PlatformSessionDirectory,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const targets = [context.getHandler(), context.getClass()];
    const isPublic =
      this.reflector.getAllAndOverride<boolean>(PUBLIC_ROUTE_KEY, targets) ===
      true;
    const isPlatform =
      this.reflector.getAllAndOverride<boolean>(PLATFORM_SCOPE_KEY, targets) ===
      true;
    const request = context.switchToHttp().getRequest<AuthedRequest>();
    const token = bearerToken(request.headers["authorization"]);

    if (isPlatform) return this.platformRoute(request, token, isPublic);

    if (isPublic) {
      // A public TENANT route still needs its tenant — fail closed.
      if (this.context.get() === undefined) throw new TenantUnresolvedError();
      return true;
    }
    if (token === undefined) {
      if (unresolved(request)) throw new TenantUnresolvedError();
      throw unauthenticated("Missing bearer access token");
    }

    let claims;
    try {
      claims = await this.tokens.verifyTenantAccessToken(token);
    } catch {
      throw unauthenticated("Invalid or expired tenant access token");
    }

    const resolved = this.context.get();
    if (resolved === undefined) {
      if (unresolved(request)) throw new TenantUnresolvedError();
      throw unauthenticated("Tenant could not be resolved for this token");
    }
    if (claims.tid !== resolved.tenantId) {
      this.logger.warn("tenant token presented under a foreign tenant context");
      throw unauthenticated(
        "Token tenant does not match this deployment context",
      );
    }

    const live = await this.sessions?.isLive(claims.psid);
    if (live === undefined || live.accountId !== claims.acct) {
      throw unauthenticated("Session expired or revoked");
    }

    const loaded = await this.repository.loadPrincipal({
      sessionId: claims.sid,
      userId: claims.sub,
      platformSessionId: claims.psid,
      accountId: claims.acct,
    });
    if (loaded === undefined) {
      throw unauthenticated("Session expired or revoked");
    }

    const required =
      this.reflector.getAllAndOverride<string[]>(
        REQUIRED_PERMISSIONS_KEY,
        targets,
      ) ?? [];
    const granted = new Set(loaded.permissions);
    const missing = required.filter((key) => !granted.has(key));
    if (missing.length > 0) {
      throw permissionDenied(missing);
    }

    const principal: AuthPrincipal = {
      userId: loaded.user.id as UserId,
      accountId: claims.acct,
      tenantSessionId: loaded.session.id as SessionId,
      platformSessionId: claims.psid,
      tenantId: resolved.tenantId as TenantId,
      user: {
        email: loaded.user.email,
        displayName: loaded.user.displayName,
        status: loaded.user.status,
        emailVerified: true,
        mfaEnabled: live.account.mfaEnabled,
        passwordChangeRequired: passwordChangeRequired(
          live.account,
          loaded.policy,
          new Date(),
        ),
      },
      permissions: granted,
      roles: new Set(loaded.roles),
      scope: { grants: loaded.grants },
    };
    request.authPrincipal = principal;
    return true;
  }

  private async platformRoute(
    request: AuthedRequest,
    token: string | undefined,
    isPublic: boolean,
  ): Promise<boolean> {
    if (token === undefined) {
      if (isPublic) return true;
      throw unauthenticated("Missing bearer access token");
    }
    let claims;
    try {
      claims = await this.tokens.verifyPlatformAccessToken(token);
    } catch {
      // Audience mismatch lands here too — a tenant token on a platform
      // route is a 401, never a silent downgrade. Public platform routes
      // (login, refresh, invite accept) simply ignore a stale bearer.
      if (isPublic) return true;
      throw unauthenticated("Invalid or expired platform access token");
    }
    const live = await this.sessions?.isLive(claims.psid);
    if (live === undefined || live.accountId !== claims.sub) {
      if (isPublic) return true;
      throw unauthenticated("Session expired or revoked");
    }
    request.platformPrincipal = {
      accountId: claims.sub,
      platformSessionId: claims.psid,
      mfaVerifiedAt: live.mfaVerifiedAt,
    };
    return true;
  }
}

function unresolved(request: AuthedRequest): boolean {
  return (
    (request as unknown as Record<symbol, unknown>)[
      TENANT_RESOLUTION_FAILED
    ] === true
  );
}

function bearerToken(header: string | undefined): string | undefined {
  if (header === undefined) return undefined;
  const [scheme, value] = header.split(" ");
  if (scheme !== "Bearer" || value === undefined || value === "") {
    return undefined;
  }
  return value;
}
