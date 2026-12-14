import { Inject, Injectable } from "@nestjs/common";

import { AuthRepository } from "../../shared/auth/auth.repository.js";
import { AuthTokenService } from "../../shared/auth/auth.tokens.js";
import { userExists } from "../../shared/auth/errors.js";
import { AUTH_MAILER, type AuthMailer } from "../../shared/auth/mailer.js";
import { normalizeEmail } from "../../shared/auth/password-policy.js";
import type { AuthPrincipal } from "../../shared/auth/principal.js";
import { auditMeta, type RequestMeta } from "../../shared/auth/request-meta.js";
import { TenantContext } from "../../shared/tenancy/tenant-context.js";

const INVITE_TTL_HOURS = 72;

/**
 * Tenant-side invite ISSUE (adr/0008 — `business.user_tokens` is
 * invite-only): a tenant admin creates an `invited` principal (no
 * Account) + its invite token in one commit. The raw token embeds the
 * tenant (`<tenantId>.<secret>`) because acceptance is platform-scoped
 * (`POST /auth/invite/accept`, catalog/accounts) and must find the RLS'd
 * token row; only its sha256 is stored. Delivery exits through
 * `AUTH_MAILER`.
 *
 * Password reset / email verify are catalog Account tokens now
 * (`catalog/accounts/account-token.service.ts`).
 */
@Injectable()
export class UserTokenService {
  constructor(
    @Inject(AuthRepository) private readonly repository: AuthRepository,
    @Inject(AuthTokenService) private readonly tokens: AuthTokenService,
    @Inject(TenantContext) private readonly context: TenantContext,
    @Inject(AUTH_MAILER) private readonly mailer: AuthMailer,
  ) {}

  /** Admin invites `email` — requires a permission-guarded caller. */
  async invite(
    inviter: AuthPrincipal,
    input: { email: string; displayName: string },
    meta: RequestMeta,
  ): Promise<{ userId: string }> {
    const normalized = normalizeEmail(input.email);
    const existing =
      await this.repository.findUserByNormalizedEmail(normalized);
    if (existing !== undefined && existing.status !== "invited") {
      throw userExists();
    }
    const raw = this.tokens.mintInviteToken(this.context.require().tenantId);
    const { user } = await this.repository.inviteNewPrincipal({
      email: input.email.trim(),
      normalizedEmail: normalized,
      displayName: input.displayName,
      tokenHash: this.tokens.hashToken(raw),
      expiresAt: new Date(Date.now() + INVITE_TTL_HOURS * 3_600_000),
      invitedBy: inviter.userId,
      audit: {
        action: "user.invite.issue",
        actorId: inviter.userId,
        actorType: "user",
        entityType: "userToken",
        changedFields: ["status"],
        newValues: { email: normalized, type: "invite", status: "pending" },
        ...auditMeta(meta),
      },
    });
    await this.mailer.sendAuthToken({
      to: normalized,
      type: "invite",
      token: raw,
      displayName: input.displayName,
    });
    return { userId: user.id };
  }
}
