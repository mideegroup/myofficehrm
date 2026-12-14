import { Inject, Injectable, Optional } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

import type { MeData, TenantSessionView } from "@myofficehrm/contracts";

import {
  MEMBERSHIP_INDEX,
  membershipStatusFor,
  type MembershipIndex,
} from "../../shared/auth/account-ports.js";
import { AuthRepository } from "../../shared/auth/auth.repository.js";
import {
  permissionDenied,
  principalStatusInvalid,
  validationFailed,
} from "../../shared/auth/errors.js";
import {
  DEFAULT_SECURITY_POLICY,
  toSecurityPolicyView,
  type SecurityPolicyView,
} from "../../shared/auth/password-policy.js";
import type { AuthPrincipal } from "../../shared/auth/principal.js";
import { auditMeta, type RequestMeta } from "../../shared/auth/request-meta.js";
import type { SessionRow } from "../../shared/auth/rows.js";
import type { Env } from "../../shared/config/env.schema.js";
import { TenantContext } from "../../shared/tenancy/tenant-context.js";

/** The admin permission that manages principals + their sessions. */
export const USER_MANAGE_PERMISSION = "user:manage";

/**
 * The TENANT side of auth (adr/0008) — what stays tenant-owned once the
 * credential moved to the catalog Account: `me`, the tenant-session
 * admin view + revocation (this tenant only), principal status changes
 * (with the membership-index mirror), and SecurityPolicy administration.
 * Login, refresh, MFA, password, reset, select-tenant and invite accept
 * are the catalog Account surface (`catalog/accounts`).
 */
@Injectable()
export class AuthService {
  constructor(
    @Inject(AuthRepository) private readonly repository: AuthRepository,
    @Inject(TenantContext) private readonly context: TenantContext,
    @Inject(ConfigService)
    private readonly config: ConfigService<Env, true>,
    @Optional()
    @Inject(MEMBERSHIP_INDEX)
    private readonly memberships?: MembershipIndex,
  ) {}

  me(principal: AuthPrincipal): MeData {
    return {
      user: {
        id: principal.userId,
        email: principal.user.email,
        displayName: principal.user.displayName,
        status: principal.user.status,
        emailVerified: principal.user.emailVerified,
        mfaEnabled: principal.user.mfaEnabled,
        passwordChangeRequired: principal.user.passwordChangeRequired,
      },
      accountId: principal.accountId,
      tenantId: principal.tenantId,
      tenantSessionId: principal.tenantSessionId,
      permissions: [...principal.permissions].sort(),
    };
  }

  // ── Tenant sessions (07 §1 admin "active sessions") ─────────────────

  /** Own sessions always; another principal's needs `user:manage`. */
  async listSessions(
    principal: AuthPrincipal,
    userId: string,
  ): Promise<TenantSessionView[]> {
    this.assertSelfOrManager(principal, userId);
    const rows = await this.repository.listSessionsForUser(userId);
    return rows.map(toSessionView);
  }

  /**
   * Revoke one tenant session — THIS tenant only: the person's platform
   * session and every other tenant stay live (adr/0008).
   */
  async revokeSession(
    principal: AuthPrincipal,
    sessionId: string,
  ): Promise<void> {
    const session = await this.repository.findSession(sessionId);
    if (session === undefined) return;
    this.assertSelfOrManager(principal, session.userId);
    await this.repository.revokeSession(
      sessionId,
      session.userId === principal.userId ? "user-signout" : "admin-revoke",
      principal.userId,
    );
  }

  // ── Principal status (adr/0009) + the index mirror (adr/0008) ───────

  /**
   * `active` ⇄ `disabled`, or terminal `revoked`, plus revocation of an
   * unaccepted invitation. The tenant transaction in `AuthRepository` locks
   * and re-reads the principal, so terminal revocation cannot be reversed by
   * a stale concurrent reactivation; it also kills sessions, revokes pending
   * invitations, and attributes the event to the acting admin in one commit.
   * The membership index mirrors the committed status afterwards (revoked →
   * no row).
   */
  async setPrincipalStatus(
    principal: AuthPrincipal,
    userId: string,
    status: "active" | "disabled" | "revoked",
    meta: RequestMeta,
  ): Promise<void> {
    const outcome = await this.repository.changePrincipalStatus({
      userId,
      status,
      actorId: principal.userId,
      meta,
    });
    if (outcome.kind === "invalid") throw principalStatusInvalid();
    if (outcome.kind === "missing") return;

    // The membership row is derived and outside the tenant transaction.
    // Mirror it even for an idempotent no-op so a retry after the first
    // call's catalog-side failure converges rather than waiting for the
    // reconcile job.
    const target = outcome.user;
    if (target.platformUserId !== null && this.memberships !== undefined) {
      const mirror = membershipStatusFor(status);
      if (mirror === undefined) {
        await this.memberships.remove(target.platformUserId, this.tenantId());
      } else {
        await this.memberships.upsert({
          accountId: target.platformUserId,
          tenantId: this.tenantId(),
          businessUserId: userId,
          status: mirror,
        });
      }
    }
  }

  // ── SecurityPolicy administration ──────────────────────────────────

  async getSecurityPolicy(): Promise<SecurityPolicyView> {
    return toSecurityPolicyView(await this.repository.getSecurityPolicy());
  }

  async updateSecurityPolicy(
    principal: AuthPrincipal,
    input: {
      [K in keyof SecurityPolicyView]?: SecurityPolicyView[K] | undefined;
    },
    meta: RequestMeta,
  ): Promise<SecurityPolicyView> {
    if (
      this.config.get("DEPLOYMENT_TOPOLOGY", { infer: true }) === "saas" &&
      input.allowedMfaMethods !== undefined &&
      input.allowedMfaMethods.length === 0
    ) {
      throw validationFailed([
        {
          path: "allowedMfaMethods",
          message:
            "at least one supported MFA method is required on SaaS for privileged roles",
        },
      ]);
    }
    if ((await this.repository.getSecurityPolicy()) === undefined) {
      await this.repository.createSecurityPolicy({
        ...DEFAULT_SECURITY_POLICY,
        allowedMfaMethods: [...DEFAULT_SECURITY_POLICY.allowedMfaMethods],
        createdBy: principal.userId,
      });
    }
    const patch = Object.fromEntries(
      Object.entries(input).filter(([, v]) => v !== undefined),
    ) as Partial<SecurityPolicyView>;
    const { allowedMfaMethods, ...rest } = patch;
    const row = await this.repository.updateSecurityPolicy(
      {
        ...rest,
        ...(allowedMfaMethods === undefined
          ? {}
          : { allowedMfaMethods: [...allowedMfaMethods] }),
      },
      {
        action: "tenant.security-policy.update",
        actorId: principal.userId,
        actorType: "user",
        entityType: "securityPolicy",
        changedFields: Object.keys(patch).sort(),
        newValues: patch,
        ...auditMeta(meta),
      },
    );
    return toSecurityPolicyView(row);
  }

  private assertSelfOrManager(principal: AuthPrincipal, userId: string): void {
    if (userId === principal.userId) return;
    if (!principal.permissions.has(USER_MANAGE_PERMISSION)) {
      throw permissionDenied([USER_MANAGE_PERMISSION]);
    }
  }

  private tenantId(): string {
    return this.context.require().tenantId;
  }
}

function toSessionView(row: SessionRow): TenantSessionView {
  return {
    id: row.id,
    userId: row.userId,
    deviceInfo: row.deviceInfo,
    userAgent: row.userAgent,
    ip: row.ip,
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    expiresAt: row.expiresAt.toISOString(),
    revokedAt: row.revokedAt?.toISOString() ?? null,
    revokedReason: row.revokedReason,
  };
}
