import type { SessionId, TenantId, UserId } from "@myofficehrm/types";
import type { Request } from "express";

import type { RequestWithId } from "../request-id/request-id.interceptor.js";

/**
 * The authenticated identity a successful guard run attaches to the
 * request (`07` §1–§2). `permissions` is the resolved
 * `resource:action` key set — loaded per request through `withTenant()`
 * so a permission grant/revoke takes effect immediately (no claim
 * staleness); the access JWT carries only identity, never authority.
 */
export interface AuthPrincipal {
  userId: UserId;
  sessionId: SessionId;
  tenantId: TenantId;
  user: {
    email: string;
    displayName: string;
    status: string;
    emailVerified: boolean;
    mfaEnabled: boolean;
    /** `lastPasswordChangeAt` older than policy `expiryDays`. */
    passwordChangeRequired: boolean;
  };
  permissions: ReadonlySet<string>;
}

export type AuthedRequest = RequestWithId & {
  authPrincipal?: AuthPrincipal;
};

export function principalOf(request: Request): AuthPrincipal | undefined {
  return (request as AuthedRequest).authPrincipal;
}
