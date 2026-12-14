import type { ExecutionContext } from "@nestjs/common";
import { SetMetadata, createParamDecorator } from "@nestjs/common";

import type {
  AuthPrincipal,
  AuthedRequest,
  PlatformPrincipal,
} from "./principal.js";

/**
 * Route metadata for the global `AuthGuard` (registered via APP_GUARD —
 * every route is protected unless marked `@Public()`, the fail-closed
 * default `07` §2/`00` §3 require).
 *
 * Routes are TENANT-scoped by default (adr/0008): they accept only an
 * `aud=tenant` access token whose `tid` matches the resolved tenant
 * context.
 *
 * `@PlatformScope()` — the routes that run WITHOUT tenant context and
 * accept only the `aud=platform` token: health, setup/*, login, refresh,
 * logout, mfa/*, memberships, select-tenant, account/*, password-reset/*,
 * email/verify, invite/accept, csrf. Audiences are never
 * interchangeable — a tenant token on a platform route (or the reverse)
 * is a 401.
 *
 * `@Public()` — no access token required. On a platform route a valid
 * platform token is still attached when presented (invite accept links
 * the signed-in Account); on a tenant route tenant context must still
 * resolve (the middleware sits before guards).
 *
 * `@RequiresPermissions('resource:action', …)` — authenticated AND the
 * resolved permission set must contain every key (server-side
 * enforcement on every protected operation).
 */
export const PUBLIC_ROUTE_KEY = "auth:public";
export const PLATFORM_SCOPE_KEY = "auth:platform-scope";
export const REQUIRED_PERMISSIONS_KEY = "auth:required-permissions";

export const Public = (): MethodDecorator & ClassDecorator =>
  SetMetadata(PUBLIC_ROUTE_KEY, true);

export const PlatformScope = (): MethodDecorator & ClassDecorator =>
  SetMetadata(PLATFORM_SCOPE_KEY, true);

export const RequiresPermissions = (
  ...keys: string[]
): MethodDecorator & ClassDecorator =>
  SetMetadata(REQUIRED_PERMISSIONS_KEY, keys);

/**
 * Parameter decorator for the guard-attached tenant principal —
 * `@CurrentUser() principal` in authenticated tenant handlers.
 */
export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthPrincipal | undefined =>
    ctx.switchToHttp().getRequest<AuthedRequest>().authPrincipal,
);

/**
 * Parameter decorator for the guard-attached platform principal —
 * `@CurrentAccount() account` in `@PlatformScope()` handlers.
 */
export const CurrentAccount = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): PlatformPrincipal | undefined =>
    ctx.switchToHttp().getRequest<AuthedRequest>().platformPrincipal,
);
