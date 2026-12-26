import { Inject, Injectable } from "@nestjs/common";

import type { InviteAcceptData } from "@myofficehrm/contracts";
import {
  activateInvitedAccount,
  findAccountById,
  findAccountEmailByNormalized,
  insertAccount,
  insertAccountEmail,
  isUniqueViolation,
  setAccountDefaultTenantIfNull,
  type PlatformExecutor,
} from "@myofficehrm/db-catalog";
import type { TenantId } from "@myofficehrm/types";

import {
  MEMBERSHIP_INDEX,
  type MembershipIndex,
} from "../../shared/auth/account-ports.js";
import { AuthTokenService } from "../../shared/auth/auth.tokens.js";
import { CredentialsService } from "../../shared/auth/credentials.service.js";
import {
  accountExists,
  invalidUserToken,
  passwordPolicyViolation,
  userExists,
  validationFailed,
} from "../../shared/auth/errors.js";
import {
  checkComplexity,
  normalizeEmail,
  passwordProfile,
} from "../../shared/auth/password-policy.js";
import type { PlatformPrincipal } from "../../shared/auth/principal.js";
import { auditMeta, type RequestMeta } from "../../shared/auth/request-meta.js";
import { TenantAccessRepository } from "../../shared/auth/tenant-access.repository.js";
import {
  TENANT_DIRECTORY,
  type TenantDirectory,
} from "../../shared/tenancy/tenant-directory.js";
import { PlatformAuditWriter } from "../audit/platform-audit-writer.js";
import { PLATFORM_EXECUTOR } from "../platform-executor.js";
import { AccountAuthService } from "./account-auth.service.js";

/**
 * Invite acceptance (adr/0008, `03` §11) — possession of the tenant-side
 * invite token proves control of the invited address:
 *
 *  - **signed in** (a valid platform bearer) → the current Account links;
 *  - **new person** → the Account is created (primary email VERIFIED by
 *    the token, password through the platform policy floor).
 *
 * Order: catalog (Account) → business (principal link + token consume,
 * `TenantAccessRepository.linkInvite`) → catalog activation → index
 * (`MEMBERSHIP_INDEX`). Every step is idempotent and a retry converges — no
 * 2PC: a re-run after a crash finds the Account by its address (password
 * re-verified), the business link already bound to that Account, activates
 * it when needed, and upserts the index row. A newly created Account starts
 * `invited`, never `active`, so even a revocation racing those commit
 * boundaries cannot leave an unlinked ACTIVE Account behind.
 */
@Injectable()
export class InviteAcceptService {
  constructor(
    @Inject(PLATFORM_EXECUTOR) private readonly platform: PlatformExecutor,
    @Inject(TENANT_DIRECTORY) private readonly directory: TenantDirectory,
    @Inject(TenantAccessRepository)
    private readonly access: TenantAccessRepository,
    @Inject(MEMBERSHIP_INDEX) private readonly memberships: MembershipIndex,
    @Inject(AuthTokenService) private readonly tokens: AuthTokenService,
    @Inject(CredentialsService)
    private readonly credentials: CredentialsService,
    @Inject(AccountAuthService) private readonly auth: AccountAuthService,
    @Inject(PlatformAuditWriter) private readonly audit: PlatformAuditWriter,
  ) {}

  async accept(
    input: { token: string; password?: string; displayName?: string },
    principal: PlatformPrincipal | undefined,
    meta: RequestMeta,
  ): Promise<InviteAcceptData> {
    const parsed = this.tokens.parseInviteToken(input.token);
    if (parsed === undefined) throw invalidUserToken();
    const tenant = await this.directory.findTenantById(
      parsed.tenantId as TenantId,
    );
    if (tenant === undefined || tenant.status !== "active") {
      throw invalidUserToken();
    }
    const tokenHash = this.tokens.hashToken(input.token);
    const invite = await this.access.findPendingInvite(tenant.id, tokenHash);
    if (
      invite === undefined ||
      (invite.status !== "pending" && invite.status !== "used") ||
      (invite.status === "pending" &&
        (invite.expired ||
          invite.principalStatus !== "invited" ||
          invite.principalPlatformUserId !== null))
    ) {
      // Principal eligibility is a PREFLIGHT: a revoked/disabled invite must
      // fail before the catalog creates or verifies an Account. `used` tokens
      // are exempt — they have their own same-Account retry/convergence path.
      throw invalidUserToken();
    }

    // ── 1. catalog: the Account ───────────────────────────────────────
    let accountId: string;
    let accountCreated = false;
    if (principal !== undefined) {
      accountId = principal.accountId;
    } else {
      if (input.password === undefined) {
        throw validationFailed([
          {
            path: "password",
            message: "required when not signed in (a new Account is created)",
          },
        ]);
      }
      if (invite.email === null) throw invalidUserToken();
      const resolved = await this.resolveOrCreateAccount(
        normalizeEmail(invite.email),
        input.password,
        input.displayName ?? invite.displayName ?? invite.email,
        meta,
      );
      accountId = resolved.accountId;
      accountCreated = resolved.created;
    }
    if (
      invite.status === "used" &&
      invite.acceptedPlatformUserId !== accountId
    ) {
      throw invalidUserToken();
    }

    // ── 2. business: link the principal + consume the token ───────────
    const linked = await this.access.linkInvite(tenant.id, {
      tokenHash,
      accountId,
      meta,
    });
    if (linked.kind === "invalid") throw invalidUserToken();
    if (linked.kind === "already-member") throw userExists();

    // ── 3. catalog: the accepted Account becomes sign-in capable ─────
    await this.activateAcceptedAccount(accountId, meta);

    // ── 4. index (+ first-membership default initialization) ─────────
    // Read BEFORE this acceptance's upsert: only an Account with no active
    // membership at all gets the first one as its implicit preference. The
    // write itself is a compare-and-set on NULL, so a concurrent explicit
    // pin or first acceptance always wins over this initialization.
    const hadActiveMembership = (
      await this.memberships.listForAccount(accountId)
    ).some((m) => m.status === "active");
    await this.memberships.upsert({
      accountId,
      tenantId: tenant.id,
      businessUserId: linked.userId,
      status: "active",
    });
    if (!hadActiveMembership) {
      await this.platform.run((db) =>
        setAccountDefaultTenantIfNull(db, accountId, tenant.id),
      );
    }
    await this.auth.event(
      { eventType: "invite-accept", success: true, platformUserId: accountId },
      meta,
    );
    return { tenantId: tenant.id, accountCreated };
  }

  /**
   * Activation is deliberately AFTER the tenant link commits. Newly created
   * invite Accounts begin `invited` (not sign-in capable); this CAS-like
   * transition makes the first successful link the moment they become
   * active. Already-active Accounts are a no-op, and any other status is a
   * cross-store race/compromise — fail before writing the membership index.
   */
  private async activateAcceptedAccount(
    accountId: string,
    meta: RequestMeta,
  ): Promise<void> {
    await this.platform.transaction(async (tx) => {
      const account = await findAccountById(tx, accountId);
      if (account === undefined) throw invalidUserToken();
      if (account.status === "active") return;
      if (account.status !== "invited") throw invalidUserToken();
      const activated = await activateInvitedAccount(tx, accountId);
      if (activated === undefined) {
        // A concurrent acceptance of the same invitation may have won the
        // CAS while this UPDATE waited on the row lock. That is convergence,
        // not failure; re-read after the wait before treating the transition
        // as impossible. Any non-active state remains a cross-store race.
        const current = await findAccountById(tx, accountId);
        if (current?.status === "active") return;
        throw invalidUserToken();
      }
      await this.audit.append(tx, {
        action: "account.activated",
        actorId: accountId,
        actorType: "user",
        entityType: "account",
        entityId: accountId,
        changedFields: ["status"],
        previousValues: { status: "invited" },
        newValues: { status: "active", via: "invite-accept" },
        ...auditMeta(meta),
      });
    });
  }

  /**
   * New-person catalog step, idempotent: an Account already owning the
   * address is a retry ONLY when the presented password verifies against
   * it (converge) — otherwise ACCOUNT_EXISTS (sign in first). A fresh
   * address mints an INVITED Account + VERIFIED primary email in one
   * platform tx; a concurrent twin loses on the global email unique and
   * converges the same way.
   */
  private async resolveOrCreateAccount(
    normalizedEmail: string,
    password: string,
    displayName: string,
    meta: RequestMeta,
  ): Promise<{ accountId: string; created: boolean }> {
    const converge = async (): Promise<{
      accountId: string;
      created: boolean;
    }> => {
      const email = await this.platform.run((db) =>
        findAccountEmailByNormalized(db, normalizedEmail),
      );
      const account =
        email === undefined
          ? undefined
          : await this.platform.run((db) =>
              findAccountById(db, email.platformUserId),
            );
      if (
        account === undefined ||
        (account.status !== "active" && account.status !== "invited") ||
        account.passwordHash === null ||
        !(await this.credentials.verifyPassword(account.passwordHash, password))
      ) {
        throw accountExists();
      }
      return { accountId: account.id, created: false };
    };

    const existing = await this.platform.run((db) =>
      findAccountEmailByNormalized(db, normalizedEmail),
    );
    if (existing !== undefined) return converge();

    const policy = await this.auth.credentialPolicy();
    const violations = checkComplexity(password, policy);
    if (violations.length > 0) throw passwordPolicyViolation(violations);
    const passwordHash = await this.credentials.hashPassword(password);
    const profile = passwordProfile(password);
    try {
      const accountId = await this.platform.transaction(async (tx) => {
        const now = new Date();
        const account = await insertAccount(tx, {
          displayName,
          passwordHash,
          passwordProfileLength: profile.length,
          passwordProfileClasses: profile.classes,
          // Two-phase invite creation: only the successful tenant link
          // activates the Account. A race/compensation failure therefore
          // leaves an unusable invited row — never an unlinked ACTIVE one.
          status: "invited",
          lastPasswordChangeAt: now,
        });
        await insertAccountEmail(tx, {
          platformUserId: account.id,
          email: normalizedEmail,
          normalizedEmail,
          kind: "primary",
          verifiedAt: now,
        });
        await this.audit.append(tx, {
          action: "account.created",
          actorId: account.id,
          actorType: "user",
          entityType: "account",
          entityId: account.id,
          changedFields: ["status"],
          newValues: { status: "invited", via: "invite-accept" },
          ...auditMeta(meta),
        });
        return account.id;
      });
      return { accountId, created: true };
    } catch (err) {
      if (isUniqueViolation(err)) return converge();
      throw err;
    }
  }
}
