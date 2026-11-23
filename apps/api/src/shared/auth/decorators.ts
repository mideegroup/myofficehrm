import type { ExecutionContext } from "@nestjs/common";
import { SetMetadata, createParamDecorator } from "@nestjs/common";

import type { AuthPrincipal, AuthedRequest } from "./principal.js";

/**
 * Route metadata for the global `AuthGuard` (registered via APP_GUARD —
 * every route is protected unless marked `@Public()`, the fail-closed
 * default `07` §2/`00` §3 require).
 *
 * `@Public()` — unauthenticated-but-resolved surfaces: login, refresh,
 * logout, password-reset request/consume, invite-accept, email-verify,
 * csrf issue, `/health`. Tenant resolution still ran (the middleware
 * sits before guards) — "public" means "no session required", not
 * "no tenant context".
 *
 * `@RequiresPermissions('resource:action', …)` — authenticated AND the
 * resolved permission set must contain every key (server-side
 * enforcement on every protected operation).
 */
export const PUBLIC_ROUTE_KEY = "auth:public";
export const REQUIRED_PERMISSIONS_KEY = "auth:required-permissions";

export const Public = (): MethodDecorator & ClassDecorator =>
  SetMetadata(PUBLIC_ROUTE_KEY, true);

export const RequiresPermissions = (
  ...keys: string[]
): MethodDecorator & ClassDecorator =>
  SetMetadata(REQUIRED_PERMISSIONS_KEY, keys);

/**
 * Parameter decorator for the guard-attached principal —
 * `@CurrentUser() principal` in authenticated handlers.
 */
export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthPrincipal | undefined =>
    ctx.switchToHttp().getRequest<AuthedRequest>().authPrincipal,
);
