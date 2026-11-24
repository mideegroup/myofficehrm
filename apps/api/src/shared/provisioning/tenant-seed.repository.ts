import { Inject, Injectable } from "@nestjs/common";
import {
  ensurePasswordPolicy,
  ensureRolePermission,
  ensureUserRole,
  findPermissionByKey,
  findRoleByKey,
  findUserByNormalizedEmail,
  findUserByRoleKey,
  insertPermission,
  insertRole,
  insertUser,
  insertUserToken,
  lockUserById,
  revokePendingUserTokens,
  SEED_ADMIN_ROLE_KEY,
  SEED_PASSWORD_POLICY,
  SEED_PERMISSIONS,
  SEED_PLACEHOLDER_PASSWORD_HASH,
  SEED_ROLE_PERMISSIONS,
  SEED_ROLES,
  type UserRow,
} from "@myofficehrm/db-business";

import { AuthTokenService } from "../auth/auth.tokens.js";
import { AuditWriter } from "../audit/audit-writer.js";
import {
  TENANT_EXECUTOR,
  type BusinessTx,
  type TenantExecutor,
} from "../db/tenant-executor.js";

/** Same 72h window as the T4 invite flow (platform/auth keeps its own). */
const INVITE_TTL_HOURS = 72;

export interface SeedAdminSpec {
  email: string;
  normalizedEmail: string;
  displayName: string;
}

export interface SeedResult {
  adminUserId: string;
  /** Raw invite token issued this call — never stored, response-only. */
  inviteToken?: string;
  inviteExpiresAt?: Date;
}

/**
 * The business-side half of tenant provisioning (P1-T5) — the `seed`
 * step's data path and the invite-token issuance the finalize path
 * reuses. Lives in `shared/` for the same reason `AuthRepository` does:
 * the provisioner's catalog half cannot import `@myofficehrm/db-business`
 * (AGENTS.md matrix) and no business bucket may reach the platform
 * executor — `shared/` is the only edge that can run `withTenant()` on
 * a tenant id carried by a job instead of a request (adr/0007 cond 11's
 * explicit `withTenant(tenantId, …)` form).
 *
 * Every method is idempotent under the ledger's claim semantics: a
 * claimed-but-killed step re-executes completely, so each write is
 * find-then-insert or an `ensure*` upsert — never a blind second insert.
 */
@Injectable()
export class TenantSeedRepository {
  constructor(
    @Inject(TENANT_EXECUTOR) private readonly executor: TenantExecutor,
    @Inject(AuthTokenService) private readonly tokens: AuthTokenService,
    @Inject(AuditWriter) private readonly audit: AuditWriter,
  ) {}

  /**
   * The `seed` step body — ONE `withTenant` transaction writing the
   * canonical business rows (spec 03 §2 seed step):
   *   1. SEED_ROLES + SEED_PERMISSIONS + grants (`resource:action`, 07 §2)
   *   2. the PasswordPolicy singleton (SEED_PASSWORD_POLICY)
   *   3. the initial admin User — `invited`, placeholder argon2id hash
   *      (SEED_PLACEHOLDER_PASSWORD_HASH — no real credential exists
   *      until invite-accept; seeding a plaintext or env-sourced
   *      password is a defect)
   *   4. an `invite` UserToken — sha256 at rest; the raw value returns to
   *      the orchestrator for the provision response (the delivery seam
   *      until a real mailer exists) — never for a log line.
   * Re-run on an already-seeded tenant is a no-op except the invite,
   * which re-issues (revoke+mint) so the caller always holds a live
   * token while the admin stays `invited`.
   */
  async seedTenant(tenantId: string, spec: SeedAdminSpec): Promise<SeedResult> {
    return this.executor.withTenant(tenantId, async (tx) => {
      // 1. Canonical RBAC (07 §2 — resource:action keys).
      const roleIds = new Map<string, string>();
      for (const role of SEED_ROLES) {
        const row =
          (await findRoleByKey(tx, role.key)) ??
          (await insertRole(tx, tenantId, role));
        roleIds.set(role.key, row.id);
      }
      for (const key of SEED_PERMISSIONS) {
        const perm =
          (await findPermissionByKey(tx, key)) ??
          (await insertPermission(tx, tenantId, { key }));
        for (const [roleKey, keys] of Object.entries(SEED_ROLE_PERMISSIONS)) {
          if (!keys.includes(key)) continue;
          const roleId = roleIds.get(roleKey);
          if (roleId !== undefined) {
            await ensureRolePermission(tx, tenantId, {
              roleId,
              permissionId: perm.id,
            });
          }
        }
      }

      // 2. The tenant PasswordPolicy singleton.
      await ensurePasswordPolicy(tx, tenantId, { ...SEED_PASSWORD_POLICY });

      // 3. The initial admin — T4 invite model: `invited` user + bound
      //    invite token; the admin sets the real password through
      //    /auth/invite/accept.
      let admin = await findUserByNormalizedEmail(tx, spec.normalizedEmail);
      const adminCreated = admin === undefined;
      admin ??= await insertUser(tx, tenantId, {
        email: spec.email,
        normalizedEmail: spec.normalizedEmail,
        passwordHash: SEED_PLACEHOLDER_PASSWORD_HASH,
        displayName: spec.displayName,
        status: "invited",
      });
      const adminRoleId = roleIds.get(SEED_ADMIN_ROLE_KEY);
      if (adminRoleId === undefined) {
        throw new Error("seed: tenant-admin role missing after ensure");
      }
      await ensureUserRole(tx, tenantId, {
        userId: admin.id,
        roleId: adminRoleId,
      });

      // The seed is a tenant-defining write — audited once, when the
      // admin row is actually created (a claimed-but-killed re-run that
      // finds the admin already seeded must not re-record the same
      // fact; the chain records what HAPPENED, not what was attempted).
      if (adminCreated) {
        await this.audit.append(tx, tenantId, {
          action: "tenant.seeded",
          actorType: "system",
          entityType: "tenant",
          entityId: tenantId,
          newValues: {
            adminUserId: admin.id,
            adminEmail: spec.normalizedEmail,
            roles: SEED_ROLES.length,
            permissions: SEED_PERMISSIONS.length,
          },
        });
      }

      // 4. The invite — only while the admin is still `invited`.
      if (admin.status !== "invited") {
        return { adminUserId: admin.id };
      }
      const invite = await this.mintInvite(tx, tenantId, admin, spec.email);
      return {
        adminUserId: admin.id,
        inviteToken: invite.raw,
        inviteExpiresAt: invite.expiresAt,
      };
    });
  }

  /**
   * Re-issue the admin's invite outside the seed step — the finalize
   * path's recovery for a run that resumed past `seed` (its raw is
   * unrecoverable by design) or whose earlier token was lost/revoked.
   * Re-issue semantics: every pending invite dies; exactly one lives.
   */
  async issueAdminInvite(
    tenantId: string,
    adminUserId: string,
  ): Promise<{ raw: string; expiresAt: Date }> {
    return this.executor.withTenant(tenantId, async (tx) => {
      const user = await lockUserById(tx, adminUserId);
      if (user === undefined) {
        throw new Error("issueAdminInvite: admin user not found");
      }
      return this.mintInvite(tx, tenantId, user, user.email);
    });
  }

  /**
   * The seeded administrator — identified by the `tenant-admin` role
   * binding, not by the provision input's email (a resume with a drifted
   * input must still find THE admin the seed wrote).
   */
  async findAdminUser(tenantId: string): Promise<UserRow | undefined> {
    return this.executor.withTenant(tenantId, (tx) =>
      findUserByRoleKey(tx, SEED_ADMIN_ROLE_KEY),
    );
  }

  /**
   * Mint-and-store one invite: revokes any pending invite for the user
   * first so exactly one is ever live (the same re-issue rule the T4
   * invite flow applies). Caller holds the raw; the row holds sha256.
   */
  private async mintInvite(
    tx: BusinessTx,
    tenantId: string,
    user: UserRow,
    email: string,
  ): Promise<{ raw: string; expiresAt: Date }> {
    const now = new Date();
    await revokePendingUserTokens(tx, user.id, "invite", now);
    const raw = this.tokens.mintOpaqueToken();
    const expiresAt = new Date(now.getTime() + INVITE_TTL_HOURS * 3_600_000);
    const row = await insertUserToken(tx, tenantId, {
      userId: user.id,
      email,
      type: "invite",
      tokenHash: this.tokens.hashToken(raw),
      expiresAt,
    });
    // Invite issuance is a credential-bearing write — audited in the
    // same commit (revoke+mint+audit; the raw value is NEVER recorded —
    // the row carries only the sha256 the token table already holds,
    // and `*tokenHash` is denylisted anyway).
    await this.audit.append(tx, tenantId, {
      action: "user.invite.issue",
      actorType: "system",
      entityType: "userToken",
      entityId: row.id,
      changedFields: ["status"],
      newValues: {
        userId: user.id,
        email,
        type: "invite",
        status: "pending",
        expiresAt,
      },
    });
    return { raw, expiresAt };
  }
}
