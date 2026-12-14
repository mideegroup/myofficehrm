import { Inject, Injectable, Logger } from "@nestjs/common";

import type { SelectTenantData } from "@myofficehrm/contracts";
import type { TenantId } from "@myofficehrm/types";

import {
  MEMBERSHIP_INDEX,
  PLATFORM_SESSION_DIRECTORY,
  type MembershipIndex,
  type PlatformSessionDirectory,
} from "../../shared/auth/account-ports.js";
import {
  ACCESS_TOKEN_TTL_SECONDS,
  AuthTokenService,
} from "../../shared/auth/auth.tokens.js";
import {
  mfaEnrollmentRequired,
  mfaStepUpRequired,
  tenantAccessDenied,
  unauthenticated,
} from "../../shared/auth/errors.js";
import type { PlatformPrincipal } from "../../shared/auth/principal.js";
import type { RequestMeta } from "../../shared/auth/request-meta.js";
import { TenantAccessRepository } from "../../shared/auth/tenant-access.repository.js";
import {
  hostBoundTenantId,
  TenantContext,
} from "../../shared/tenancy/tenant-context.js";
import {
  TENANT_DIRECTORY,
  type TenantDirectory,
} from "../../shared/tenancy/tenant-directory.js";
import { AccountAuthService } from "./account-auth.service.js";
import { AccountMfaService } from "./account-mfa.service.js";

/**
 * `POST /auth/select-tenant` — the second step of the token exchange
 * (adr/0008):
 *
 *   1. the platform session is live and its Account `active` (the
 *      PLATFORM_SESSION_DIRECTORY read — also the expiry + credential
 *      facts the entry policy needs);
 *   2. TENANT_DIRECTORY reports the tenant `active`;
 *   3. inside `withTenant()` (`TenantAccessRepository.enterTenant`): the
 *      AUTHORITATIVE principal check, the SecurityPolicy evaluation
 *      (fail-closed), the tenant-session converge, the
 *      AuthenticationEvent;
 *   4. best-effort membership `last_accessed_at` (+ index self-heal);
 *   5. the tenant access token (`aud=tenant`, `sub` principal, `acct`,
 *      `tid`, `sid`, `psid`).
 *
 * Unknown tenant, suspended tenant, non-member, inactive principal, and
 * a policy denial all answer the identical constant-shape
 * `TENANT_ACCESS_DENIED`.
 */
@Injectable()
export class TenantEntryService {
  private readonly logger = new Logger(TenantEntryService.name);

  constructor(
    @Inject(PLATFORM_SESSION_DIRECTORY)
    private readonly sessions: PlatformSessionDirectory,
    @Inject(TENANT_DIRECTORY) private readonly directory: TenantDirectory,
    @Inject(TenantAccessRepository)
    private readonly access: TenantAccessRepository,
    @Inject(MEMBERSHIP_INDEX) private readonly memberships: MembershipIndex,
    @Inject(AuthTokenService) private readonly tokens: AuthTokenService,
    @Inject(AccountAuthService) private readonly auth: AccountAuthService,
    @Inject(AccountMfaService) private readonly mfa: AccountMfaService,
    @Inject(TenantContext) private readonly tenantContext: TenantContext,
  ) {}

  async selectTenant(
    principal: PlatformPrincipal,
    input: { tenantId: string; tenantSessionId?: string },
    meta: RequestMeta,
  ): Promise<SelectTenantData> {
    const live = await this.sessions.isLive(principal.platformSessionId);
    if (live === undefined || live.accountId !== principal.accountId) {
      throw unauthenticated("Session expired or revoked");
    }
    const deny = async (failureReason: string): Promise<never> => {
      await this.auth.event(
        {
          eventType: "select-tenant",
          success: false,
          failureReason,
          platformUserId: principal.accountId,
        },
        meta,
      );
      throw tenantAccessDenied();
    };

    const hostTenant = hostBoundTenantId(this.tenantContext.get());
    if (
      hostTenant !== undefined &&
      hostTenant.toLowerCase() !== input.tenantId.toLowerCase()
    ) {
      // On fixed/vanity/subdomain origins the host is itself the tenant
      // authority. Accepting another workspace here would mint a token every
      // later request must reject as a host/token disagreement. UUID spelling
      // is case-insensitive even though PostgreSQL emits lowercase text.
      return deny("host-tenant-mismatch");
    }

    const tenant = await this.directory.findTenantById(
      input.tenantId as TenantId,
    );
    if (tenant === undefined || tenant.status !== "active") {
      return deny("unknown-tenant");
    }

    const outcome = await this.access.enterTenant(tenant.id, {
      accountId: principal.accountId,
      platformSessionId: principal.platformSessionId,
      platformSessionExpiresAt: live.expiresAt,
      mfaVerifiedAt: live.mfaVerifiedAt,
      account: live.account,
      meta,
    });
    switch (outcome.kind) {
      case "denied":
        return deny(outcome.reason ?? "not-member");
      case "policy-denied":
        return deny(outcome.reason);
      case "mfa-enrollment-required":
        await this.auth.event(
          {
            eventType: "select-tenant",
            success: false,
            failureReason: "mfa-enrollment-required",
            platformUserId: principal.accountId,
          },
          meta,
        );
        throw mfaEnrollmentRequired();
      case "mfa-step-up-required":
        await this.auth.event(
          {
            eventType: "select-tenant",
            success: false,
            failureReason: "mfa-step-up-required",
            platformUserId: principal.accountId,
          },
          meta,
        );
        throw mfaStepUpRequired(
          await this.mfa.stepUpChallenge(
            principal.accountId,
            principal.platformSessionId,
          ),
        );
      case "entered":
        break;
    }

    // Best-effort index stamp + self-heal — the index is derived; a
    // failure here never blocks an entry the authoritative check passed.
    try {
      await this.memberships.upsert({
        accountId: principal.accountId,
        tenantId: tenant.id,
        businessUserId: outcome.principal.id,
        status: "active",
      });
      await this.memberships.touchLastAccessed(principal.accountId, tenant.id);
    } catch (err) {
      this.logger.warn(
        `membership index touch failed (${err instanceof Error ? err.name : "error"}) — the reconcile job repairs it`,
      );
    }

    const accessToken = await this.tokens.signTenantAccessToken({
      sub: outcome.principal.id,
      acct: principal.accountId,
      tid: tenant.id,
      sid: outcome.session.id,
      psid: principal.platformSessionId,
    });
    await this.auth.event(
      {
        eventType: "select-tenant",
        success: true,
        platformUserId: principal.accountId,
      },
      meta,
    );
    return {
      accessToken,
      accessTokenExpiresIn: ACCESS_TOKEN_TTL_SECONDS,
      tenantId: tenant.id,
      tenantSlug: tenant.slug,
      tenantName: tenant.name,
      tenantSessionId: outcome.session.id,
      principal: {
        id: outcome.principal.id,
        email: outcome.principal.email,
        displayName: outcome.principal.displayName,
        status: "active",
      },
      passwordChangeRequired: outcome.passwordChangeRequired,
    };
  }
}
