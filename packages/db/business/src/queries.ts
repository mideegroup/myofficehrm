import { randomUUID } from "node:crypto";

import { and, count, desc, eq, isNull, lte, ne, or, sql } from "drizzle-orm";

import type { BusinessTx } from "./executor.js";
import { SYSTEM_PRINCIPAL_ID } from "./seed.js";
import {
  auditLogs,
  authenticationEvents,
  permissions,
  rolePermissions,
  roles,
  securityPolicies,
  sessions,
  tenantSettings,
  userRoles,
  users,
  userTokens,
} from "./schema.js";

/**
 * Business query functions — the ONLY place drizzle operators are
 * composed for business reads. Domain buckets cannot import
 * `drizzle-orm` (the AGENTS.md driver denylist covers them), so queries
 * live here in the driver-layer package and repositories orchestrate
 * them inside `withTenant()` — the `tx` is already RLS-scoped to the
 * resolved tenant.
 *
 * Credentials are not tenant data (adr/0008): there is no password,
 * MFA-secret, recovery-code or refresh-credential helper here — those
 * live on the catalog Account (`@myofficehrm/db-catalog`).
 */
export async function countTenantUsers(tx: BusinessTx): Promise<number> {
  const rows = await tx.select({ n: count() }).from(users);
  return rows[0]?.n ?? 0;
}

// ── Users (Tenant Security Principals — adr/0009) ─────────────────────

export type UserRow = typeof users.$inferSelect;

/**
 * Contact-email lookup — the tenant contact / invite-target address
 * (D20). NEVER a sign-in lookup: the sign-in identity is the catalog
 * Account's verified primary email. Legitimate uses are invite dedupe
 * and the operator invite path.
 */
export async function findUserByNormalizedEmail(
  tx: BusinessTx,
  normalizedEmail: string,
): Promise<UserRow | undefined> {
  const rows = await tx
    .select()
    .from(users)
    .where(
      and(
        eq(users.normalizedEmail, normalizedEmail),
        sql`${users.status} <> 'revoked'`,
      ),
    )
    .limit(1);
  return rows[0];
}

export async function findUserById(
  tx: BusinessTx,
  userId: string,
): Promise<UserRow | undefined> {
  const rows = await tx
    .select()
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return rows[0];
}

/**
 * The principal an Account holds in the context tenant — the
 * authoritative select-tenant read (`UNIQUE (tenant_id,
 * platform_user_id)` makes it at most one).
 */
export async function findUserByPlatformUserId(
  tx: BusinessTx,
  platformUserId: string,
): Promise<UserRow | undefined> {
  const rows = await tx
    .select()
    .from(users)
    .where(eq(users.platformUserId, platformUserId))
    .limit(1);
  return rows[0];
}

/** Account-linked principals of the context tenant — the membership
 *  reconcile job's authoritative side. */
export async function listAccountLinkedUsers(
  tx: BusinessTx,
): Promise<Pick<UserRow, "id" | "platformUserId" | "status" | "userType">[]> {
  return tx
    .select({
      id: users.id,
      platformUserId: users.platformUserId,
      status: users.status,
      userType: users.userType,
    })
    .from(users)
    .where(sql`${users.platformUserId} IS NOT NULL`);
}

/**
 * `SELECT … FOR UPDATE` — the invite reissue/accept paths lock the user
 * row so two runners converging on the same principal serialize.
 */
export async function lockUserById(
  tx: BusinessTx,
  userId: string,
): Promise<UserRow | undefined> {
  const rows = await tx
    .select()
    .from(users)
    .where(eq(users.id, userId))
    .for("update")
    .limit(1);
  return rows[0];
}

export type UserType = "user" | "api_user" | "system_job" | "support";
export type UserStatus = "invited" | "active" | "disabled" | "revoked";

export interface InsertUserInput {
  /** Explicit ids are for deterministic provisioning/test principals. */
  id?: string;
  userType?: UserType;
  /**
   * VALUE reference to the catalog Account — never a cross-domain FK
   * (spec 03 §12). NULL while invited and always NULL for
   * api_user/system_job; an `active` human principal must bind a real
   * Account id (users_active_account_check).
   */
  platformUserId?: string | null;
  isVisible?: boolean;
  /** Tenant contact / invite target — nullable for non-human principals. */
  email?: string | null;
  normalizedEmail?: string | null;
  displayName: string;
  status: UserStatus;
  createdBy?: string | null;
}

export async function insertUser(
  tx: BusinessTx,
  tenantId: string,
  input: InsertUserInput,
): Promise<UserRow> {
  const rows = await tx
    .insert(users)
    .values({
      tenantId,
      id: input.id ?? randomUUID(),
      userType: input.userType ?? "user",
      platformUserId: input.platformUserId ?? null,
      isVisible: input.isVisible ?? true,
      email: input.email ?? null,
      normalizedEmail: input.normalizedEmail ?? null,
      displayName: input.displayName,
      status: input.status,
      ...(input.createdBy === undefined ? {} : { createdBy: input.createdBy }),
    })
    .returning();
  const row = rows[0];
  if (row === undefined) throw new Error("users insert returned no row");
  return row;
}

/** Last successful tenant entry (select-tenant). */
export async function touchUserLastAccess(
  tx: BusinessTx,
  userId: string,
  at: Date,
): Promise<void> {
  await tx
    .update(users)
    .set({
      lastAccessAt: at,
      rowversion: sql`${users.rowversion} + 1`,
      updatedBy: userId,
      updatedAt: new Date(),
    })
    .where(eq(users.id, userId));
}

/**
 * Principal status write. `revoked` is terminal even for callers that bypass
 * the service-level transition machine: the UPDATE itself refuses to touch a
 * revoked row, so a stale concurrent reactivation cannot reverse a committed
 * revocation (CWE-362). Returns the updated row, or `undefined` when the row
 * was absent or already terminal.
 */
export async function setUserStatus(
  tx: BusinessTx,
  userId: string,
  status: UserStatus,
  actorId: string = userId,
): Promise<UserRow | undefined> {
  const rows = await tx
    .update(users)
    .set({
      rowversion: sql`${users.rowversion} + 1`,
      status,
      updatedBy: actorId,
      updatedAt: new Date(),
    })
    .where(and(eq(users.id, userId), ne(users.status, "revoked")))
    .returning();
  return rows[0];
}

/**
 * Invite acceptance's business step (adr/0008): an `invited` principal
 * binds the accepting Account and turns `active` in ONE compare-and-set.
 * Returns the updated row, or `undefined` when the principal was not in
 * the bindable state (already linked/revoked) — the caller re-reads to
 * decide between idempotent convergence and refusal.
 */
export async function linkUserToAccount(
  tx: BusinessTx,
  userId: string,
  platformUserId: string,
): Promise<UserRow | undefined> {
  const rows = await tx
    .update(users)
    .set({
      platformUserId,
      status: "active",
      rowversion: sql`${users.rowversion} + 1`,
      updatedBy: userId,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(users.id, userId),
        eq(users.status, "invited"),
        isNull(users.platformUserId),
      ),
    )
    .returning();
  return rows[0];
}

// ── SecurityPolicy (spec 03 §3 — the tenant ENTRY policy) ─────────────

export type SecurityPolicyRow = typeof securityPolicies.$inferSelect;

/** The tenant-level entry policy row (UNIQUE (tenant_id) singleton). */
export async function getSecurityPolicy(
  tx: BusinessTx,
): Promise<SecurityPolicyRow | undefined> {
  const rows = await tx.select().from(securityPolicies).limit(1);
  return rows[0];
}

export type InsertSecurityPolicyInput = Omit<
  typeof securityPolicies.$inferInsert,
  "tenantId"
>;

export async function insertSecurityPolicy(
  tx: BusinessTx,
  tenantId: string,
  input: InsertSecurityPolicyInput,
): Promise<SecurityPolicyRow> {
  const rows = await tx
    .insert(securityPolicies)
    .values({ tenantId, ...input })
    .returning();
  const row = rows[0];
  if (row === undefined)
    throw new Error("security_policies insert returned no row");
  return row;
}

/**
 * Idempotent policy write — `ON CONFLICT DO NOTHING` on the
 * `UNIQUE (tenant_id)` singleton so a seed re-run never duplicates (or
 * clobbers) the tenant's policy row.
 */
export async function ensureSecurityPolicy(
  tx: BusinessTx,
  tenantId: string,
  input: InsertSecurityPolicyInput,
): Promise<void> {
  await tx
    .insert(securityPolicies)
    .values({ tenantId, ...input })
    .onConflictDoNothing({ target: securityPolicies.tenantId });
}

export type SecurityPolicyPatch = Partial<
  Pick<
    SecurityPolicyRow,
    | "requireMfa"
    | "allowedMfaMethods"
    | "sessionIdleMinutes"
    | "sessionAbsoluteMinutes"
    | "ssoEnforced"
    | "minPasswordLength"
    | "requiredPasswordClasses"
    | "maxPasswordAgeDays"
  >
>;

/** Tenant-admin edit — stamps the acting principal + rowversion. */
export async function updateSecurityPolicy(
  tx: BusinessTx,
  patch: SecurityPolicyPatch,
  actorId: string,
): Promise<SecurityPolicyRow | undefined> {
  const rows = await tx
    .update(securityPolicies)
    .set({
      ...patch,
      rowversion: sql`${securityPolicies.rowversion} + 1`,
      updatedBy: actorId,
      updatedAt: new Date(),
    })
    .returning();
  return rows[0];
}

// ── TenantSetting (spec 03 §8) ────────────────────────────────────────

export type TenantSettingRow = typeof tenantSettings.$inferSelect;

/** One setting row by key — RLS scopes it to the context tenant. */
export async function getTenantSetting(
  tx: BusinessTx,
  key: string,
): Promise<TenantSettingRow | undefined> {
  const rows = await tx
    .select()
    .from(tenantSettings)
    .where(eq(tenantSettings.key, key))
    .limit(1);
  return rows[0];
}

/**
 * Idempotent setting write — `ON CONFLICT (tenant_id, key) DO UPDATE`
 * so the entitlement-snapshot refresh path rewrites in place instead of
 * delete+insert (and a re-resolve can never duplicate the row).
 */
export async function upsertTenantSetting(
  tx: BusinessTx,
  tenantId: string,
  key: string,
  value: unknown,
  actorId?: string | null,
): Promise<void> {
  await tx
    .insert(tenantSettings)
    .values({
      tenantId,
      key,
      value,
      ...(actorId === undefined ? {} : { createdBy: actorId }),
    })
    .onConflictDoUpdate({
      target: [tenantSettings.tenantId, tenantSettings.key],
      set: {
        value,
        rowversion: sql`${tenantSettings.rowversion} + 1`,
        ...(actorId === undefined ? {} : { updatedBy: actorId }),
        updatedAt: new Date(),
      },
    });
}

/**
 * Seed-default variant — `ON CONFLICT (tenant_id, key) DO NOTHING`: the
 * provisioning seed writes the DEFAULT only where the key is absent. A
 * `seed refresh` must never clobber a value the tenant already set
 * (leave.md §4.1's `leave.yearStart` is the first consumer — the tenant
 * owns the row once it exists).
 */
export async function ensureTenantSetting(
  tx: BusinessTx,
  tenantId: string,
  key: string,
  value: unknown,
  actorId?: string | null,
): Promise<void> {
  await tx
    .insert(tenantSettings)
    .values({
      tenantId,
      key,
      value,
      ...(actorId === undefined ? {} : { createdBy: actorId }),
    })
    .onConflictDoNothing({
      target: [tenantSettings.tenantId, tenantSettings.key],
    });
}

/** Purge the context tenant's settings — fixture/retention cleanup. */
export async function deleteTenantSettings(tx: BusinessTx): Promise<void> {
  await tx.delete(tenantSettings);
}

// ── Sessions (tenant session — adr/0008) ──────────────────────────────

export type SessionRow = typeof sessions.$inferSelect;

export type SessionRevokedReason =
  | "user-signout"
  | "admin-revoke"
  | "expired"
  | "credential-change"
  | "principal-revoked";

export interface InsertSessionInput {
  id?: string;
  userId: string;
  /** VALUE ref → the catalog platform session (03 §12). */
  platformSessionId: string;
  mfaSatisfiedAt?: Date | null;
  deviceInfo?: string;
  userAgent?: string;
  ip?: string;
  lastUsedAt: Date;
  idleExpiresAt: Date;
  expiresAt: Date;
  /** Normally derived from the session owner; explicit only for tests. */
  createdBy?: string | null | undefined;
}

function sessionValues(tenantId: string, input: InsertSessionInput) {
  return {
    tenantId,
    id: input.id ?? randomUUID(),
    userId: input.userId,
    platformSessionId: input.platformSessionId,
    mfaSatisfiedAt: input.mfaSatisfiedAt ?? null,
    ...(input.deviceInfo === undefined ? {} : { deviceInfo: input.deviceInfo }),
    ...(input.userAgent === undefined ? {} : { userAgent: input.userAgent }),
    ...(input.ip === undefined ? {} : { ip: input.ip }),
    lastUsedAt: input.lastUsedAt,
    idleExpiresAt: input.idleExpiresAt,
    expiresAt: input.expiresAt,
    createdBy: input.createdBy ?? input.userId,
  };
}

export async function insertSession(
  tx: BusinessTx,
  tenantId: string,
  input: InsertSessionInput,
): Promise<SessionRow> {
  const rows = await tx
    .insert(sessions)
    .values(sessionValues(tenantId, input))
    .returning();
  const row = rows[0];
  if (row === undefined) throw new Error("sessions insert returned no row");
  return row;
}

export async function findSessionById(
  tx: BusinessTx,
  sessionId: string,
): Promise<SessionRow | undefined> {
  const rows = await tx
    .select()
    .from(sessions)
    .where(eq(sessions.id, sessionId))
    .limit(1);
  return rows[0];
}

/** The live (unrevoked) tenant session of a platform session, if any —
 *  at most one by the partial unique. */
export async function findLiveSessionForPlatformSession(
  tx: BusinessTx,
  platformSessionId: string,
): Promise<SessionRow | undefined> {
  const rows = await tx
    .select()
    .from(sessions)
    .where(
      and(
        eq(sessions.platformSessionId, platformSessionId),
        isNull(sessions.revokedAt),
      ),
    )
    .limit(1);
  return rows[0];
}

/**
 * Whether an administrator has revoked a tenant session derived from this
 * platform session. Such a revocation is a per-device security decision:
 * the same platform session must not silently converge back into the tenant;
 * the person signs in globally again and enters under a new platform session.
 */
export async function hasAdminRevokedSessionForPlatformSession(
  tx: BusinessTx,
  platformSessionId: string,
): Promise<boolean> {
  const rows = await tx
    .select({ id: sessions.id })
    .from(sessions)
    .where(
      and(
        eq(sessions.platformSessionId, platformSessionId),
        eq(sessions.revokedReason, "admin-revoke"),
      ),
    )
    .limit(1);
  return rows.length > 0;
}

/**
 * Create-or-reuse, step 1: an idle- or absolute-expired live row for the
 * platform session is revoked (`expired`) so the partial unique frees up
 * for a re-entry. Returns the revoked count.
 */
export async function revokeExpiredSessionsForPlatformSession(
  tx: BusinessTx,
  platformSessionId: string,
  now: Date,
): Promise<number> {
  const rows = await tx
    .update(sessions)
    .set({
      revokedAt: now,
      revokedReason: "expired",
      rowversion: sql`${sessions.rowversion} + 1`,
      updatedBy: SYSTEM_PRINCIPAL_ID,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(sessions.platformSessionId, platformSessionId),
        isNull(sessions.revokedAt),
        or(lte(sessions.expiresAt, now), lte(sessions.idleExpiresAt, now)),
      ),
    )
    .returning({ id: sessions.id });
  return rows.length;
}

/**
 * Create-or-reuse, step 2: `INSERT … ON CONFLICT DO NOTHING` against the
 * partial unique `(tenant_id, platform_session_id) WHERE revoked_at IS
 * NULL`. `undefined` = a concurrent entry won; the caller re-reads
 * {@link findLiveSessionForPlatformSession} and converges on the winner.
 */
export async function insertSessionIfAbsent(
  tx: BusinessTx,
  tenantId: string,
  input: InsertSessionInput,
): Promise<SessionRow | undefined> {
  const rows = await tx
    .insert(sessions)
    .values(sessionValues(tenantId, input))
    .onConflictDoNothing()
    .returning();
  return rows[0];
}

/** Throttled guard touch — sliding idle window + last-use stamp. */
export async function touchSession(
  tx: BusinessTx,
  sessionId: string,
  patch: { lastUsedAt: Date; idleExpiresAt: Date },
): Promise<void> {
  await tx
    .update(sessions)
    .set({ ...patch, updatedAt: new Date() })
    .where(and(eq(sessions.id, sessionId), isNull(sessions.revokedAt)));
}

/** Tenant-session listing for a principal — the admin "active sessions"
 *  view (07 §1) and spec assertions. Newest first. */
export async function listSessionsForUser(
  tx: BusinessTx,
  userId: string,
): Promise<SessionRow[]> {
  return tx
    .select()
    .from(sessions)
    .where(eq(sessions.userId, userId))
    .orderBy(desc(sessions.createdAt), desc(sessions.id));
}

/** Revocation sets `revokedAt` + `revokedReason` (`03` §3). */
export async function revokeSession(
  tx: BusinessTx,
  sessionId: string,
  reason: SessionRevokedReason,
  at: Date,
  actorId: string,
): Promise<void> {
  await tx
    .update(sessions)
    .set({
      rowversion: sql`${sessions.rowversion} + 1`,
      revokedAt: at,
      revokedReason: reason,
      updatedBy: actorId,
      updatedAt: new Date(),
    })
    .where(and(eq(sessions.id, sessionId), isNull(sessions.revokedAt)));
}

/** Bulk revoke a principal's live tenant sessions in this tenant only —
 *  tenant-admin revoke / principal disable. Returns the revoked count. */
export async function revokeSessionsForUser(
  tx: BusinessTx,
  userId: string,
  reason: SessionRevokedReason,
  at: Date,
  actorId: string = userId,
): Promise<number> {
  const rows = await tx
    .update(sessions)
    .set({
      rowversion: sql`${sessions.rowversion} + 1`,
      revokedAt: at,
      revokedReason: reason,
      updatedBy: actorId,
      updatedAt: new Date(),
    })
    .where(and(eq(sessions.userId, userId), isNull(sessions.revokedAt)))
    .returning({ id: sessions.id });
  return rows.length;
}

// ── UserTokens (invite only — adr/0008) ───────────────────────────────

export type UserTokenRow = typeof userTokens.$inferSelect;

export interface InsertUserTokenInput {
  /** The invited principal (status `invited`). */
  userId: string;
  email?: string;
  type: "invite";
  tokenHash: string;
  expiresAt: Date;
  invitedBy?: string;
  createdBy?: string | null;
  employeeId?: string; // §7.4 sendInvite — the token is targeted at the
  // employee it will bind (user_tokens.employee_id forward-ref).
}

export async function insertUserToken(
  tx: BusinessTx,
  tenantId: string,
  input: InsertUserTokenInput,
): Promise<UserTokenRow> {
  const rows = await tx
    .insert(userTokens)
    .values({
      tenantId,
      userId: input.userId,
      ...(input.email === undefined ? {} : { email: input.email }),
      type: input.type,
      tokenHash: input.tokenHash,
      expiresAt: input.expiresAt,
      ...(input.invitedBy === undefined ? {} : { invitedBy: input.invitedBy }),
      ...(input.employeeId === undefined
        ? {}
        : { employeeId: input.employeeId }),
      ...(input.createdBy === undefined
        ? input.invitedBy === undefined
          ? {}
          : { createdBy: input.invitedBy }
        : { createdBy: input.createdBy }),
      status: "pending",
    })
    .returning();
  const row = rows[0];
  if (row === undefined) throw new Error("user_tokens insert returned no row");
  return row;
}

export async function findUserTokenByHash(
  tx: BusinessTx,
  tokenHash: string,
): Promise<UserTokenRow | undefined> {
  const rows = await tx
    .select()
    .from(userTokens)
    .where(eq(userTokens.tokenHash, tokenHash))
    .limit(1);
  return rows[0];
}

/** Accept-path lock — two accepts of one token serialize. */
export async function lockUserTokenByHash(
  tx: BusinessTx,
  tokenHash: string,
): Promise<UserTokenRow | undefined> {
  const rows = await tx
    .select()
    .from(userTokens)
    .where(eq(userTokens.tokenHash, tokenHash))
    .for("update")
    .limit(1);
  return rows[0];
}

/** A user's token rows (admin view / assertions) — newest first. */
export async function listUserTokensForUser(
  tx: BusinessTx,
  userId: string,
): Promise<UserTokenRow[]> {
  return tx
    .select()
    .from(userTokens)
    .where(eq(userTokens.userId, userId))
    .orderBy(desc(userTokens.createdAt), desc(userTokens.id));
}

/** pending | used | revoked | expired — the §3 single-use transitions. */
export async function markUserToken(
  tx: BusinessTx,
  tokenId: string,
  patch: {
    status: string;
    usedAt?: Date;
    acceptedAt?: Date;
    acceptedPlatformUserId?: string;
  },
  actorId: string,
): Promise<void> {
  await tx
    .update(userTokens)
    .set({
      ...patch,
      rowversion: sql`${userTokens.rowversion} + 1`,
      updatedBy: actorId,
      updatedAt: new Date(),
    })
    .where(eq(userTokens.id, tokenId));
}

/** Re-issue semantics: older pending invites for the principal die first. */
export async function revokePendingUserTokens(
  tx: BusinessTx,
  userId: string,
  at: Date,
  actorId: string,
): Promise<void> {
  await tx
    .update(userTokens)
    .set({
      rowversion: sql`${userTokens.rowversion} + 1`,
      status: "revoked",
      updatedBy: actorId,
      updatedAt: at,
    })
    .where(
      and(eq(userTokens.userId, userId), eq(userTokens.status, "pending")),
    );
}

// ── AuthenticationEvent (tenant entry — adr/0008) ─────────────────────

/** The tenant-entry `authentication_events.event_type` vocabulary. */
export const AUTHENTICATION_EVENT_TYPES = [
  "tenant-entry",
  "tenant-session-revoke",
  "mfa-step-up",
  "principal-status-change",
  "invite-issue",
  "invite-accept",
] as const;
export type AuthenticationEventType =
  (typeof AUTHENTICATION_EVENT_TYPES)[number];

export interface InsertAuthEventInput {
  userId?: string;
  eventType: AuthenticationEventType;
  success: boolean;
  failureReason?: string;
  ip?: string;
  userAgent?: string;
  /** Normally derived from the resolved principal when one is known. */
  createdBy?: string | null | undefined;
}

/** Tenant-entry telemetry (`03` §3) — userId nullable: failures may not
 *  resolve to a principal. */
export async function insertAuthenticationEvent(
  tx: BusinessTx,
  tenantId: string,
  input: InsertAuthEventInput,
): Promise<void> {
  await tx.insert(authenticationEvents).values({
    tenantId,
    ...(input.userId === undefined ? {} : { userId: input.userId }),
    eventType: input.eventType,
    success: input.success,
    ...(input.failureReason === undefined
      ? {}
      : { failureReason: input.failureReason }),
    ...(input.ip === undefined ? {} : { ip: input.ip }),
    ...(input.userAgent === undefined ? {} : { userAgent: input.userAgent }),
    ...(input.createdBy !== undefined
      ? { createdBy: input.createdBy }
      : input.userId === undefined
        ? {}
        : { createdBy: input.userId }),
  });
}

export type AuthenticationEventRow = typeof authenticationEvents.$inferSelect;

export async function listAuthenticationEvents(
  tx: BusinessTx,
  filter?: { userId?: string; eventType?: AuthenticationEventType },
): Promise<AuthenticationEventRow[]> {
  const conditions = [];
  if (filter?.userId !== undefined) {
    conditions.push(eq(authenticationEvents.userId, filter.userId));
  }
  if (filter?.eventType !== undefined) {
    conditions.push(eq(authenticationEvents.eventType, filter.eventType));
  }
  return tx
    .select()
    .from(authenticationEvents)
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(authenticationEvents.createdAt, authenticationEvents.id);
}

// ── RBAC — Role / Permission / RolePermission / UserRole ──────────────

export type RoleRow = typeof roles.$inferSelect;
export type PermissionRow = typeof permissions.$inferSelect;
export type UserRoleRow = typeof userRoles.$inferSelect;

/**
 * The user's effective `resource:action` key set via
 * user_roles → role_permissions → permissions — the FLAT union the
 * guard's metadata check consumes. Row-scope is a separate axis: the
 * grant-level scope bindings (`scopeDepartmentId`/`scopeLocationId`/
 * `scopeManagerId`) ride `listScopedUserGrants` below and bound the
 * employee-row set each key reaches (P2-T8 — `03` §3 scope columns +
 * employee-core §8.2's `team:read` intersection rule).
 */
export async function listPermissionKeysForUser(
  tx: BusinessTx,
  userId: string,
): Promise<string[]> {
  const rows = await tx
    .selectDistinct({ key: permissions.key })
    .from(userRoles)
    .innerJoin(
      rolePermissions,
      and(
        eq(rolePermissions.tenantId, userRoles.tenantId),
        eq(rolePermissions.roleId, userRoles.roleId),
      ),
    )
    .innerJoin(
      permissions,
      and(
        eq(permissions.tenantId, rolePermissions.tenantId),
        eq(permissions.id, rolePermissions.permissionId),
      ),
    )
    .where(eq(userRoles.userId, userId));
  return rows.map((r) => r.key);
}

/**
 * The user's role KEY set via user_roles → roles — carried on the
 * principal alongside `permissions` so gates that bind a ROLE (not a
 * resolved key) can evaluate: `03` §10's unpurge + purged-view gates
 * are `system-administrator`-role checks, not permission checks.
 */
export async function listRoleKeysForUser(
  tx: BusinessTx,
  userId: string,
): Promise<string[]> {
  const rows = await tx
    .selectDistinct({ key: roles.key })
    .from(userRoles)
    .innerJoin(
      roles,
      and(
        eq(roles.tenantId, userRoles.tenantId),
        eq(roles.id, userRoles.roleId),
      ),
    )
    .where(eq(userRoles.userId, userId));
  return rows.map((r) => r.key);
}

/**
 * One row per (user_roles binding × permission key the role grants) —
 * the principal's scope descriptor input (P2-T8, `03` §3): each
 * binding carries its role's key + permission keys + the `scope_*`
 * bounds, folded per binding in the caller into `ScopedGrant`s. A
 * binding on a role with zero permissions still returns a row
 * (`permissionKey` null) — the grant itself is what scopes.
 */
export async function listScopedUserGrants(
  tx: BusinessTx,
  userId: string,
): Promise<
  {
    userRoleId: string;
    roleKey: string;
    permissionKey: string | null;
    scopeType: UserRoleScopeType;
    scopeDepartmentId: string | null;
    scopeLocationId: string | null;
    scopeManagerId: string | null;
    scopeGroupId: string | null;
  }[]
> {
  return tx
    .select({
      userRoleId: userRoles.id,
      roleKey: roles.key,
      permissionKey: permissions.key,
      scopeType: userRoles.scopeType,
      scopeDepartmentId: userRoles.scopeDepartmentId,
      scopeLocationId: userRoles.scopeLocationId,
      scopeManagerId: userRoles.scopeManagerId,
      scopeGroupId: userRoles.scopeGroupId,
    })
    .from(userRoles)
    .innerJoin(
      roles,
      and(
        eq(roles.tenantId, userRoles.tenantId),
        eq(roles.id, userRoles.roleId),
      ),
    )
    .leftJoin(
      rolePermissions,
      and(
        eq(rolePermissions.tenantId, userRoles.tenantId),
        eq(rolePermissions.roleId, userRoles.roleId),
      ),
    )
    .leftJoin(
      permissions,
      and(
        eq(permissions.tenantId, rolePermissions.tenantId),
        eq(permissions.id, rolePermissions.permissionId),
      ),
    )
    .where(eq(userRoles.userId, userId));
}

/**
 * user_roles scope bindings — a retired dept/location must not leave a
 * role scope pointing at it (`03` §3 scope columns are value refs).
 * Lives with the identity queries: `user_roles` is an identity table —
 * the org lifecycle gate consumes the count but does not own the read.
 */
export async function countUserRolesScopedToDepartment(
  tx: BusinessTx,
  departmentId: string,
): Promise<number> {
  const rows = await tx
    .select({ n: count() })
    .from(userRoles)
    .where(eq(userRoles.scopeDepartmentId, departmentId));
  return rows[0]?.n ?? 0;
}

export async function countUserRolesScopedToLocation(
  tx: BusinessTx,
  locationId: string,
): Promise<number> {
  const rows = await tx
    .select({ n: count() })
    .from(userRoles)
    .where(eq(userRoles.scopeLocationId, locationId));
  return rows[0]?.n ?? 0;
}

export async function findRoleByKey(
  tx: BusinessTx,
  key: string,
): Promise<RoleRow | undefined> {
  const rows = await tx.select().from(roles).where(eq(roles.key, key)).limit(1);
  return rows[0];
}

export async function insertRole(
  tx: BusinessTx,
  tenantId: string,
  input: {
    key: string;
    name: string;
    isSystem?: boolean;
    createdBy?: string | null;
  },
): Promise<RoleRow> {
  const rows = await tx
    .insert(roles)
    .values({
      tenantId,
      key: input.key,
      name: input.name,
      isSystem: input.isSystem ?? false,
      ...(input.createdBy === undefined ? {} : { createdBy: input.createdBy }),
    })
    .returning();
  const row = rows[0];
  if (row === undefined) throw new Error("roles insert returned no row");
  return row;
}

export async function listPermissionKeys(tx: BusinessTx): Promise<string[]> {
  const rows = await tx.select({ key: permissions.key }).from(permissions);
  return rows.map((row) => row.key);
}

export async function findPermissionByKey(
  tx: BusinessTx,
  key: string,
): Promise<PermissionRow | undefined> {
  const rows = await tx
    .select()
    .from(permissions)
    .where(eq(permissions.key, key))
    .limit(1);
  return rows[0];
}

export async function insertPermission(
  tx: BusinessTx,
  tenantId: string,
  input: { key: string; description?: string; createdBy?: string | null },
): Promise<PermissionRow> {
  const rows = await tx
    .insert(permissions)
    .values({
      tenantId,
      key: input.key,
      ...(input.description === undefined
        ? {}
        : { description: input.description }),
      ...(input.createdBy === undefined ? {} : { createdBy: input.createdBy }),
    })
    .returning();
  const row = rows[0];
  if (row === undefined) throw new Error("permissions insert returned no row");
  return row;
}

export async function insertRolePermission(
  tx: BusinessTx,
  tenantId: string,
  input: { roleId: string; permissionId: string; createdBy?: string | null },
): Promise<void> {
  await tx.insert(rolePermissions).values({
    tenantId,
    roleId: input.roleId,
    permissionId: input.permissionId,
    ...(input.createdBy === undefined ? {} : { createdBy: input.createdBy }),
  });
}

/**
 * Idempotent grant — the seed step's re-run path. `ON CONFLICT DO
 * NOTHING` on the (tenant, role, permission) unique makes a second seed
 * pass a no-op instead of a unique-violation abort.
 */
export async function ensureRolePermission(
  tx: BusinessTx,
  tenantId: string,
  input: { roleId: string; permissionId: string; createdBy?: string | null },
): Promise<void> {
  await tx
    .insert(rolePermissions)
    .values({
      tenantId,
      roleId: input.roleId,
      permissionId: input.permissionId,
      ...(input.createdBy === undefined ? {} : { createdBy: input.createdBy }),
    })
    .onConflictDoNothing({
      target: [
        rolePermissions.tenantId,
        rolePermissions.roleId,
        rolePermissions.permissionId,
      ],
    });
}

/**
 * The holder of a role key (used by the provisioner to find the seeded
 * admin — the role binding, not the caller's current input, identifies
 * who the admin is).
 */
export async function findUserByRoleKey(
  tx: BusinessTx,
  roleKey: string,
): Promise<UserRow | undefined> {
  const rows = await tx
    .select({ user: users })
    .from(userRoles)
    .innerJoin(
      roles,
      and(
        eq(roles.tenantId, userRoles.tenantId),
        eq(roles.id, userRoles.roleId),
      ),
    )
    .innerJoin(
      users,
      and(
        eq(users.tenantId, userRoles.tenantId),
        eq(users.id, userRoles.userId),
      ),
    )
    .where(eq(roles.key, roleKey))
    .limit(1);
  return rows[0]?.user;
}

/** Cascades role_permissions + user_roles (FKs are ON DELETE CASCADE). */
export async function deleteRole(
  tx: BusinessTx,
  roleId: string,
): Promise<void> {
  await tx.delete(roles).where(eq(roles.id, roleId));
}

/** Cascades role_permissions (FK is ON DELETE CASCADE). */
export async function deletePermission(
  tx: BusinessTx,
  permissionId: string,
): Promise<void> {
  await tx.delete(permissions).where(eq(permissions.id, permissionId));
}

/** The tenant's policy row — RLS scopes the delete to the context tenant. */
export async function deleteSecurityPolicy(tx: BusinessTx): Promise<void> {
  await tx.delete(securityPolicies);
}

/** Purge the context tenant's telemetry — fixture/retention cleanup. */
export async function deleteAuthenticationEvents(
  tx: BusinessTx,
): Promise<void> {
  await tx.delete(authenticationEvents);
}

export type UserRoleScopeType = "all" | "self" | "scoped";

export interface InsertUserRoleInput {
  userId: string;
  roleId: string;
  /**
   * Explicit scope mode (adr/0009): `all` is unbounded within the role's
   * keys, `self` is the linked employee only, and `scoped` consumes the
   * `scope_*` bounds. Defaults to `all` only because legacy/simple
   * call sites carry no mode; callers binding any scope column must pass
   * `scoped` explicitly — the database CHECK rejects inference.
   */
  scopeType?: UserRoleScopeType;
  scopeDepartmentId?: string;
  scopeLocationId?: string;
  scopeManagerId?: string;
  /** The named scope collection (`03` §3, scope-groups): bounds the
   *  grant to the group's live member bounds — maintained centrally,
   *  never repeated per user. */
  scopeGroupId?: string;
  createdBy?: string | null;
}

/**
 * Idempotent role binding — same re-run rationale as ensureRolePermission
 * (the unique spans the scope columns with NULLS NOT DISTINCT).
 */
export async function ensureUserRole(
  tx: BusinessTx,
  tenantId: string,
  input: InsertUserRoleInput,
): Promise<boolean> {
  const rows = await tx
    .insert(userRoles)
    .values({
      tenantId,
      userId: input.userId,
      roleId: input.roleId,
      scopeType: input.scopeType ?? "all",
      ...(input.scopeDepartmentId === undefined
        ? {}
        : { scopeDepartmentId: input.scopeDepartmentId }),
      ...(input.scopeLocationId === undefined
        ? {}
        : { scopeLocationId: input.scopeLocationId }),
      ...(input.scopeManagerId === undefined
        ? {}
        : { scopeManagerId: input.scopeManagerId }),
      ...(input.scopeGroupId === undefined
        ? {}
        : { scopeGroupId: input.scopeGroupId }),
      ...(input.createdBy === undefined ? {} : { createdBy: input.createdBy }),
    })
    .onConflictDoNothing({
      target: [
        userRoles.tenantId,
        userRoles.userId,
        userRoles.roleId,
        userRoles.scopeType,
        userRoles.scopeDepartmentId,
        userRoles.scopeLocationId,
        userRoles.scopeManagerId,
        userRoles.scopeGroupId,
      ],
    })
    .returning({ id: userRoles.id });
  // true when the binding was actually written — callers audit NEW
  // grants only (a privilege change must never be a silent no-op).
  return rows.length > 0;
}

export async function insertUserRole(
  tx: BusinessTx,
  tenantId: string,
  input: InsertUserRoleInput,
): Promise<UserRoleRow> {
  const rows = await tx
    .insert(userRoles)
    .values({
      tenantId,
      userId: input.userId,
      roleId: input.roleId,
      scopeType: input.scopeType ?? "all",
      ...(input.scopeDepartmentId === undefined
        ? {}
        : { scopeDepartmentId: input.scopeDepartmentId }),
      ...(input.scopeLocationId === undefined
        ? {}
        : { scopeLocationId: input.scopeLocationId }),
      ...(input.scopeManagerId === undefined
        ? {}
        : { scopeManagerId: input.scopeManagerId }),
      ...(input.scopeGroupId === undefined
        ? {}
        : { scopeGroupId: input.scopeGroupId }),
      ...(input.createdBy === undefined ? {} : { createdBy: input.createdBy }),
    })
    .returning();
  const row = rows[0];
  if (row === undefined) throw new Error("user_roles insert returned no row");
  return row;
}

// ── Audit chain (P1-T7) ─────────────────────────────────────────────────
// The hash-chained append primitives. The AuditWriter composes these
// inside the caller's withTenant() transaction: lock the chain head,
// read it, append the linked row — all before the state change commits.
// spec 03 §8; the canonical-hash contract lives in shared/audit.

export type AuditLogRow = typeof auditLogs.$inferSelect;

/**
 * The chain-head mutex: `pg_advisory_xact_lock`, NOT `pg_advisory_lock`
 * — xact-scoped releases at commit/rollback; a session-scoped advisory
 * lock would leak into the shared `app_runtime` pool (the same reason
 * `withTenant()` sets `app.current_tenant_id` transaction-locally —
 * the T5 provisioning lock documents the pool-leak lesson). Keyed by
 * chain scope: one lock per tenant chain (the chain's prev_hash links
 * are per-tenant, so two tenants appending never contend).
 *
 * `BusinessTx`-only by signature: outside a transaction the lock
 * acquires and releases in the same instant — a silent no-op the type
 * system should not permit.
 */
export async function acquireAuditChainLock(
  tx: BusinessTx,
  tenantId: string,
): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(hashtextextended(${"myofficehrm-audit-business:" + tenantId}, 0))`,
  );
}

/** The current chain head (RLS scopes the read to the tx's tenant). */
export async function selectAuditChainHead(
  tx: BusinessTx,
): Promise<{ seq: number; hash: string } | undefined> {
  const rows = await tx
    .select({ seq: auditLogs.seq, hash: auditLogs.hash })
    .from(auditLogs)
    .orderBy(desc(auditLogs.seq))
    .limit(1);
  return rows[0];
}

/**
 * The canonical inet text for hashing. `host($1::inet)` runs the
 * input through Postgres's own canonicalization (lowercase, compressed
 * IPv6, mask stripped) so the hashed bytes match exactly what a
 * verifier reads back from the stored `inet` column. An unparseable
 * input raises — a failed audit append fails the transaction, which is
 * the posture the chain exists for (never a silent skip).
 *
 * This fail-closed posture makes correct `TRUST_PROXY` configuration
 * load-bearing: a misconfigured proxy yields garbage X-Forwarded-For →
 * unparseable `request.ip` → FAILED WRITES, not silent skips. If you
 * are debugging a failed request that traces here, check the proxy
 * chain before weakening this — the strictness is deliberate.
 */
export async function canonicalInet(
  tx: BusinessTx,
  ip: string,
): Promise<string> {
  const rows = await tx.execute<{ ip: string }>(
    sql`SELECT host(${ip}::inet) AS ip`,
  );
  return rows.rows[0]!.ip;
}

export type BusinessAuditActorType =
  "user" | "api_user" | "system_job" | "support";

export interface InsertAuditLogInput {
  /** Writer-supplied — the hash binds it, so it must NOT default. */
  id: string;
  seq: number;
  actorId: string | null;
  actorType: BusinessAuditActorType;
  action: string;
  entityType: string | null;
  entityId: string | null;
  timestamp: Date;
  changedFields: unknown;
  previousValues: unknown;
  newValues: unknown;
  requestId: string | null;
  ip: string | null;
  userAgent: string | null;
  prevHash: string | null;
  hash: string;
  /** The append itself is system/user authored — normally the actor id. */
  createdBy?: string | null;
}

export async function insertAuditLog(
  tx: BusinessTx,
  tenantId: string,
  input: InsertAuditLogInput,
): Promise<AuditLogRow> {
  const rows = await tx
    .insert(auditLogs)
    .values({
      tenantId,
      id: input.id,
      seq: input.seq,
      actorId: input.actorId,
      actorType: input.actorType,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId,
      timestamp: input.timestamp,
      changedFields: input.changedFields,
      previousValues: input.previousValues,
      newValues: input.newValues,
      requestId: input.requestId,
      ip: input.ip,
      userAgent: input.userAgent,
      prevHash: input.prevHash,
      hash: input.hash,
      ...(input.createdBy === undefined ? {} : { createdBy: input.createdBy }),
    })
    .returning();
  return rows[0]!;
}

/** Every chain row for the tx's tenant, oldest first (verifier order). */
export async function listAuditLogs(tx: BusinessTx): Promise<AuditLogRow[]> {
  return tx.select().from(auditLogs).orderBy(auditLogs.seq);
}

/**
 * Fixture seams (integration specs only — mirrors the catalog package's
 * deleteTenantsBySlug/backdateProvisioningJob convention). Product code
 * never calls these: they exist so specs can ATTEMPT the mutations the
 * append-only grant posture forbids — as app_runtime both throw
 * insufficient-privilege (42501), which IS the assertion.
 */
export async function attemptAuditRowUpdate(
  tx: BusinessTx,
  id: string,
  newValues: unknown,
): Promise<void> {
  await tx
    .update(auditLogs)
    .set({
      rowversion: sql`${auditLogs.rowversion} + 1`,
      newValues,
    })
    .where(eq(auditLogs.id, id));
}

export async function attemptAuditRowDelete(
  tx: BusinessTx,
  id: string,
): Promise<void> {
  await tx.delete(auditLogs).where(eq(auditLogs.id, id));
}
