import type { SessionId, TenantId, UserId } from "@myofficehrm/types";
import type { Request } from "express";

import type { RequestWithId } from "../request-id/request-id.interceptor.js";

/**
 * A single `user_roles` binding's scope descriptor (`03` §3, P2-T8):
 * the role's key, the permission keys that role grants, and the
 * binding's optional `scope_*` bounds — `scopeManagerId` roots a
 * `team:read` subtree at a named manager (the §4.4 chain),
 * `scopeGroupId` names a reusable collection of dept/location bounds
 * maintained centrally (employee-core §8), and every bound narrows
 * the employee-row set the grant's keys reach (intersection, never
 * union — the group expands to ONE bound in the intersect).
 * `scopeType` is explicit (adr/0009): `all` is unbounded within the
 * granted permissions, `self` resolves only the principal's own linked
 * employee, and `scoped` consumes the `scope_*` bounds. Scope columns
 * never infer the mode — an all-NULL `scoped` row is impossible by
 * database CHECK, and an all-NULL `all` row no longer means anything
 * other than the explicit mode it declares.
 */
export type ScopeType = "all" | "self" | "scoped";

export interface ScopedGrant {
  roleKey: string;
  keys: ReadonlySet<string>;
  scopeType: ScopeType;
  scopeDepartmentId: string | null;
  scopeLocationId: string | null;
  scopeManagerId: string | null;
  scopeGroupId: string | null;
}

/**
 * The authenticated identity a successful guard run attaches to the
 * request (`07` §1–§2). `permissions` is the resolved
 * `resource:action` key set — loaded per request through `withTenant()`
 * so a permission grant/revoke takes effect immediately (no claim
 * staleness); the access JWT carries only identity, never authority.
 * `roles` is the held ROLE key set — some gates bind the role itself
 * (`03` §10: unpurge + the Purged view are `system-administrator`-only),
 * which the resolved permission set cannot express. `scope.grants` is
 * the per-binding scope descriptor — the `ScopeResolver` expands it
 * into the caller's employee-row set; row-filtering is NOT baked into
 * the guard (the descriptor is just the folded `user_roles` rows).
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
  roles: ReadonlySet<string>;
  scope: { grants: readonly ScopedGrant[] };
}

export type AuthedRequest = RequestWithId & {
  authPrincipal?: AuthPrincipal;
};

export function principalOf(request: Request): AuthPrincipal | undefined {
  return (request as AuthedRequest).authPrincipal;
}
