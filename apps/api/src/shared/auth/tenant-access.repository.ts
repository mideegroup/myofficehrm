import { Inject, Injectable } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

import {
  findLiveSessionForPlatformSession,
  findUserById,
  findUserByPlatformUserId,
  findUserTokenByHash,
  getSecurityPolicy,
  hasAdminRevokedSessionForPlatformSession,
  insertAuthenticationEvent,
  insertSessionIfAbsent,
  linkUserToAccount,
  listAccountLinkedUsers,
  listRoleKeysForUser,
  lockUserById,
  lockUserTokenByHash,
  markUserToken,
  revokeExpiredSessionsForPlatformSession,
  revokeSession,
  SYSTEM_PRINCIPAL_ID,
  touchUserLastAccess,
  type SessionRow,
  type UserRow,
} from "@myofficehrm/db-business";

import { AuditWriter } from "../audit/audit-writer.js";
import { TENANT_EXECUTOR, type TenantExecutor } from "../db/tenant-executor.js";
import type { AccountCredentialFacts } from "./account-ports.js";
import {
  applySaasPrivilegedMfaPolicy,
  evaluateMfaEntry,
  passwordChangeRequired,
  toSecurityPolicyView,
} from "./password-policy.js";
import { isInteractiveUser } from "./rows.js";
import type { Env } from "../config/env.schema.js";

export interface EntryMeta {
  ip?: string;
  userAgent?: string;
  deviceInfo?: string;
  requestId?: string;
}

export type TenantEntryOutcome =
  | { kind: "denied"; reason?: string }
  | { kind: "mfa-enrollment-required"; userId: string }
  | { kind: "mfa-step-up-required"; userId: string }
  | {
      kind: "policy-denied";
      userId: string;
      reason: "mfa-method-not-allowed" | "sso-enforced";
    }
  | {
      kind: "entered";
      principal: Pick<UserRow, "id" | "displayName" | "email" | "userType">;
      session: SessionRow;
      passwordChangeRequired: boolean;
    };

export type InviteLinkOutcome =
  | { kind: "linked"; userId: string; email: string | null; converged: boolean }
  | { kind: "invalid" }
  | { kind: "already-member" };

/**
 * The BUSINESS half of tenant entry + invite acceptance (adr/0008) —
 * `withTenant()` on a tenant id carried by the orchestration (the
 * provisioning `TenantSeedRepository` pattern): `catalog/accounts` owns
 * the orchestration and the catalog half, but cannot import
 * `@myofficehrm/db-business`, so the tenant-scoped steps live here.
 *
 * Every method runs ONE tenant transaction — the authoritative principal
 * check, the SecurityPolicy read, the tenant-session converge, and the
 * AuthenticationEvent commit together.
 */
@Injectable()
export class TenantAccessRepository {
  constructor(
    @Inject(TENANT_EXECUTOR) private readonly executor: TenantExecutor,
    @Inject(AuditWriter) private readonly audit: AuditWriter,
    @Inject(ConfigService) private readonly config: ConfigService<Env, true>,
  ) {}

  /**
   * select-tenant, step 3 (adr/0008):
   *   1. the AUTHORITATIVE principal: `platform_user_id = account`,
   *      `status='active'`, interactive type (`user`/`support`) — the
   *      membership index only populates the picker;
   *   2. the tenant SecurityPolicy, fail-closed (`ssoEnforced` denies;
   *      MFA required → enrollment/step-up; verified sessions enter
   *      immediately — no double 2FA); profile/age →
   *      `passwordChangeRequired`;
   *   3. tenant-session converge — expired rows revoked first, then
   *      INSERT … ON CONFLICT DO NOTHING against the partial unique and
   *      re-read, so concurrent entries share one live session; expiry =
   *      min(platform expiry, entry + session_absolute_minutes);
   *   4. `last_access_at` + the `tenant-entry` AuthenticationEvent.
   * Denials still commit their event (telemetry outlives the attempt).
   */
  enterTenant(
    tenantId: string,
    input: {
      accountId: string;
      platformSessionId: string;
      platformSessionExpiresAt: Date;
      mfaVerifiedAt: Date | null;
      account: AccountCredentialFacts;
      meta: EntryMeta;
    },
  ): Promise<TenantEntryOutcome> {
    return this.executor.withTenant(tenantId, async (tx) => {
      const now = new Date();
      const event = (e: {
        success: boolean;
        userId?: string;
        failureReason?: string;
        eventType?: "tenant-entry" | "mfa-step-up";
      }) =>
        insertAuthenticationEvent(tx, tenantId, {
          eventType: e.eventType ?? "tenant-entry",
          success: e.success,
          ...(e.userId === undefined ? {} : { userId: e.userId }),
          ...(e.failureReason === undefined
            ? {}
            : { failureReason: e.failureReason }),
          ...(input.meta.ip === undefined ? {} : { ip: input.meta.ip }),
          ...(input.meta.userAgent === undefined
            ? {}
            : { userAgent: input.meta.userAgent }),
        });

      const principal = await findUserByPlatformUserId(tx, input.accountId);
      if (
        principal === undefined ||
        principal.status !== "active" ||
        !isInteractiveUser(principal)
      ) {
        await event({
          success: false,
          failureReason:
            principal === undefined ? "no-principal" : "principal-not-active",
          ...(principal === undefined ? {} : { userId: principal.id }),
        });
        return {
          kind: "denied",
          reason:
            principal === undefined ? "no-principal" : "principal-not-active",
        };
      }

      const tenantPolicy = toSecurityPolicyView(await getSecurityPolicy(tx));
      const deploymentTopology = this.config.get("DEPLOYMENT_TOPOLOGY", {
        infer: true,
      });
      const roleKeys =
        deploymentTopology === "saas"
          ? await listRoleKeysForUser(tx, principal.id)
          : undefined;
      const policy = applySaasPrivilegedMfaPolicy(
        tenantPolicy,
        deploymentTopology,
        roleKeys,
      );
      const mfa = evaluateMfaEntry({
        policy,
        mfaEnabled: input.account.mfaEnabled,
        mfaVerifiedAt: input.mfaVerifiedAt,
      });
      if (mfa.kind === "denied") {
        await event({
          success: false,
          userId: principal.id,
          failureReason: mfa.reason,
        });
        return {
          kind: "policy-denied",
          userId: principal.id,
          reason: mfa.reason,
        };
      }
      if (mfa.kind === "enrollment-required") {
        await event({
          success: false,
          userId: principal.id,
          failureReason: "mfa-enrollment-required",
        });
        return { kind: "mfa-enrollment-required", userId: principal.id };
      }
      if (mfa.kind === "step-up-required") {
        await event({
          success: false,
          userId: principal.id,
          eventType: "mfa-step-up",
          failureReason: "mfa-step-up-required",
        });
        return { kind: "mfa-step-up-required", userId: principal.id };
      }

      if (
        await hasAdminRevokedSessionForPlatformSession(
          tx,
          input.platformSessionId,
        )
      ) {
        // A tenant admin's per-device revocation must survive refresh-driven
        // automatic re-entry. Only a fresh global sign-in (a new platform
        // session) may enter this tenant again.
        await event({
          success: false,
          userId: principal.id,
          failureReason: "session-admin-revoked",
        });
        return { kind: "denied", reason: "session-admin-revoked" };
      }

      await revokeExpiredSessionsForPlatformSession(
        tx,
        input.platformSessionId,
        now,
      );
      let session = await findLiveSessionForPlatformSession(
        tx,
        input.platformSessionId,
      );
      if (session !== undefined && session.userId !== principal.id) {
        // A platform session belongs to ONE Account, and an Account holds
        // one principal per tenant — a mismatch is a stale binding
        // (re-linked principal); it never carries over.
        await revokeSession(
          tx,
          session.id,
          "principal-revoked",
          now,
          SYSTEM_PRINCIPAL_ID,
        );
        session = undefined;
      }
      if (session === undefined) {
        const expiresAt = new Date(
          Math.min(
            input.platformSessionExpiresAt.getTime(),
            now.getTime() + policy.sessionAbsoluteMinutes * 60_000,
          ),
        );
        session =
          (await insertSessionIfAbsent(tx, tenantId, {
            userId: principal.id,
            platformSessionId: input.platformSessionId,
            mfaSatisfiedAt: input.mfaVerifiedAt,
            ...(input.meta.deviceInfo === undefined
              ? {}
              : { deviceInfo: input.meta.deviceInfo }),
            ...(input.meta.userAgent === undefined
              ? {}
              : { userAgent: input.meta.userAgent }),
            ...(input.meta.ip === undefined ? {} : { ip: input.meta.ip }),
            lastUsedAt: now,
            idleExpiresAt: new Date(
              Math.min(
                expiresAt.getTime(),
                now.getTime() + policy.sessionIdleMinutes * 60_000,
              ),
            ),
            expiresAt,
          })) ??
          (await findLiveSessionForPlatformSession(
            tx,
            input.platformSessionId,
          ));
        if (session === undefined) {
          throw new Error(
            "tenant session converge: no live row after ON CONFLICT re-read",
          );
        }
      }

      await touchUserLastAccess(tx, principal.id, now);
      await event({ success: true, userId: principal.id });
      return {
        kind: "entered",
        principal: {
          id: principal.id,
          displayName: principal.displayName,
          email: principal.email,
          userType: principal.userType,
        },
        session,
        passwordChangeRequired: passwordChangeRequired(
          input.account,
          policy,
          now,
        ),
      };
    });
  }

  /**
   * Invite acceptance, business step (adr/0008 — order catalog →
   * business → index, each idempotent): the invite token (locked) binds
   * the accepting Account to its `invited` principal (`invited → active`,
   * `platform_user_id` set) and is consumed recording
   * `accepted_platform_user_id`, with the audit row + `invite-accept`
   * event in the same commit. A retry after this step committed (the
   * index write failed) converges: a `used` token already accepted by the
   * SAME Account returns `linked` again.
   */
  linkInvite(
    tenantId: string,
    input: { tokenHash: string; accountId: string; meta: EntryMeta },
  ): Promise<InviteLinkOutcome> {
    return this.executor.withTenant(tenantId, async (tx) => {
      const now = new Date();
      // Lock order is principal → token everywhere. Principal revocation also
      // revokes pending invites while holding the principal lock; taking the
      // locks in the opposite order here would make revocation/acceptance a
      // deadlock pair. The first token read is therefore unlocked only as a
      // lookup of its immutable user binding; the locked row below is the one
      // every status/expiry decision uses.
      const initial = await findUserTokenByHash(tx, input.tokenHash);
      if (
        initial === undefined ||
        initial.type !== "invite" ||
        initial.userId === null
      ) {
        return { kind: "invalid" };
      }
      const principalForLock = await lockUserById(tx, initial.userId);
      if (principalForLock === undefined) return { kind: "invalid" };
      const token = await lockUserTokenByHash(tx, input.tokenHash);
      if (
        token === undefined ||
        token.type !== "invite" ||
        token.userId !== initial.userId
      ) {
        return { kind: "invalid" };
      }
      const principal = principalForLock;
      if (token.status === "used") {
        if (token.acceptedPlatformUserId !== input.accountId) {
          return { kind: "invalid" };
        }
        return principal.platformUserId === input.accountId &&
          principal.status === "active"
          ? {
              kind: "linked",
              userId: principal.id,
              email: principal.email,
              converged: true,
            }
          : { kind: "invalid" };
      }
      if (token.status !== "pending") return { kind: "invalid" };
      if (token.expiresAt.getTime() <= now.getTime()) {
        await markUserToken(tx, token.id, { status: "expired" }, token.userId);
        return { kind: "invalid" };
      }

      // An Account holds at most one principal per tenant.
      const existing = await findUserByPlatformUserId(tx, input.accountId);
      if (existing !== undefined && existing.id !== principal.id) {
        return { kind: "already-member" };
      }
      const resumableLink =
        principal.platformUserId === input.accountId &&
        principal.status === "active";
      const bindable =
        principal.platformUserId === null && principal.status === "invited";
      if (!resumableLink && !bindable) return { kind: "invalid" };

      let linked: UserRow | undefined = principal;
      if (!resumableLink) {
        linked = await linkUserToAccount(tx, principal.id, input.accountId);
        if (linked === undefined) return { kind: "invalid" };
      }
      await markUserToken(
        tx,
        token.id,
        {
          status: "used",
          usedAt: now,
          acceptedAt: now,
          acceptedPlatformUserId: input.accountId,
        },
        principal.id,
      );
      await this.audit.append(tx, tenantId, {
        action: "user.invite.accept",
        actorId: principal.id,
        actorType: "user",
        entityType: "user",
        entityId: principal.id,
        changedFields: ["platformUserId", "status"],
        previousValues: { status: principal.status, platformUserId: null },
        newValues: { status: "active", platformUserId: input.accountId },
        ...(input.meta.requestId === undefined
          ? {}
          : { requestId: input.meta.requestId }),
        ...(input.meta.ip === undefined ? {} : { ip: input.meta.ip }),
        ...(input.meta.userAgent === undefined
          ? {}
          : { userAgent: input.meta.userAgent }),
      });
      await insertAuthenticationEvent(tx, tenantId, {
        userId: principal.id,
        eventType: "invite-accept",
        success: true,
        ...(input.meta.ip === undefined ? {} : { ip: input.meta.ip }),
        ...(input.meta.userAgent === undefined
          ? {}
          : { userAgent: input.meta.userAgent }),
      });
      return {
        kind: "linked",
        userId: principal.id,
        email: principal.email,
        converged: false,
      };
    });
  }

  /** The invite's target address — the accept path verifies a new
   *  Account's primary email against it (possession proves control). */
  findPendingInvite(
    tenantId: string,
    tokenHash: string,
  ): Promise<
    | {
        email: string | null;
        displayName: string | null;
        status: string;
        acceptedPlatformUserId: string | null;
        principalStatus: string | null;
        principalPlatformUserId: string | null;
        expired: boolean;
      }
    | undefined
  > {
    return this.executor.withTenant(tenantId, async (tx) => {
      const token = await lockUserTokenByHash(tx, tokenHash);
      if (
        token === undefined ||
        token.type !== "invite" ||
        token.userId === null
      ) {
        return undefined;
      }
      const principal = await findUserById(tx, token.userId);
      return {
        email: token.email ?? principal?.normalizedEmail ?? null,
        displayName: principal?.displayName ?? null,
        status: token.status,
        acceptedPlatformUserId: token.acceptedPlatformUserId,
        principalStatus: principal?.status ?? null,
        principalPlatformUserId: principal?.platformUserId ?? null,
        expired: token.expiresAt.getTime() <= Date.now(),
      };
    });
  }

  /** The membership reconcile job's authoritative side — every
   *  Account-linked principal of the tenant. */
  listAccountLinkedPrincipals(
    tenantId: string,
  ): Promise<
    { userId: string; accountId: string; status: string; userType: string }[]
  > {
    return this.executor.withTenant(tenantId, async (tx) =>
      (await listAccountLinkedUsers(tx)).map((u) => ({
        userId: u.id,
        accountId: u.platformUserId!,
        status: u.status,
        userType: u.userType,
      })),
    );
  }
}
