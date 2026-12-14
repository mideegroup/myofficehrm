import type {
  DataEnvelope,
  MeData,
  TenantSessionView,
} from "@myofficehrm/contracts";
import {
  Body,
  Controller,
  Get,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import type { Request } from "express";
import { z } from "zod";

import {
  inviteBody,
  parseBody,
  securityPolicyPatchBody,
} from "../../shared/auth/auth.dto.js";
import {
  CurrentUser,
  RequiresPermissions,
} from "../../shared/auth/decorators.js";
import type { SecurityPolicyView } from "../../shared/auth/password-policy.js";
import type { AuthPrincipal } from "../../shared/auth/principal.js";
import { requestIdOf, requestMeta } from "../../shared/auth/request-meta.js";
import type { RequestWithId } from "../../shared/request-id/request-id.interceptor.js";
import { AuthService, USER_MANAGE_PERMISSION } from "./auth.service.js";
import { UserTokenService } from "./user-token.service.js";

const uuid = z.string().uuid();
const principalStatusBody = z.object({
  status: z.enum(["active", "disabled", "revoked"]),
});

/**
 * The TENANT auth surface (adr/0008) — tenant-scoped routes (the
 * default): an `aud=tenant` token whose `tid` matches the resolved
 * tenant. `me`, invite ISSUE (permission `user:invite`), the tenant
 * "active sessions" view + revocation (this tenant only), principal
 * status (`user:manage`), and the SecurityPolicy (`settings:write`).
 *
 * The credential surface — login, refresh, logout, MFA, password,
 * reset, select-tenant, invite accept — is the catalog Account
 * controller (`catalog/accounts/accounts.controller.ts`, all
 * `@PlatformScope()`).
 */
@Controller("auth")
export class AuthController {
  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(UserTokenService) private readonly userTokens: UserTokenService,
  ) {}

  @Get("me")
  me(
    @CurrentUser() principal: AuthPrincipal,
    @Req() request: RequestWithId,
  ): DataEnvelope<MeData> {
    return { data: this.auth.me(principal), requestId: requestIdOf(request) };
  }

  @RequiresPermissions("user:invite")
  @Post("invite")
  async invite(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ): Promise<DataEnvelope<{ ok: true; userId: string }>> {
    const input = parseBody(inviteBody, body);
    const { userId } = await this.userTokens.invite(
      principal,
      { email: input.email, displayName: input.displayName },
      requestMeta(request),
    );
    return { data: { ok: true, userId }, requestId: requestIdOf(request) };
  }

  /** Own tenant sessions, or `?userId=` another's (`user:manage`). */
  @Get("sessions")
  async sessions(
    @CurrentUser() principal: AuthPrincipal,
    @Query("userId") userId: string | undefined,
    @Req() request: RequestWithId,
  ): Promise<DataEnvelope<TenantSessionView[]>> {
    const target =
      userId === undefined ? principal.userId : parseBody(uuid, userId);
    return {
      data: await this.auth.listSessions(principal, target),
      requestId: requestIdOf(request),
    };
  }

  @Post("sessions/:id/revoke")
  async revokeSession(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ): Promise<DataEnvelope<{ ok: true }>> {
    await this.auth.revokeSession(principal, parseBody(uuid, id));
    return { data: { ok: true }, requestId: requestIdOf(request) };
  }

  @RequiresPermissions(USER_MANAGE_PERMISSION)
  @Post("users/:id/status")
  async setPrincipalStatus(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ): Promise<DataEnvelope<{ ok: true }>> {
    const input = parseBody(principalStatusBody, body);
    await this.auth.setPrincipalStatus(
      principal,
      parseBody(uuid, id),
      input.status,
      requestMeta(request),
    );
    return { data: { ok: true }, requestId: requestIdOf(request) };
  }

  @RequiresPermissions("settings:write")
  @Get("security-policy")
  async getSecurityPolicy(
    @Req() request: RequestWithId,
  ): Promise<DataEnvelope<SecurityPolicyView>> {
    return {
      data: await this.auth.getSecurityPolicy(),
      requestId: requestIdOf(request),
    };
  }

  @RequiresPermissions("settings:write")
  @Patch("security-policy")
  async updateSecurityPolicy(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ): Promise<DataEnvelope<SecurityPolicyView>> {
    const patch = parseBody(securityPolicyPatchBody, body);
    return {
      data: await this.auth.updateSecurityPolicy(
        principal,
        patch,
        requestMeta(request),
      ),
      requestId: requestIdOf(request),
    };
  }
}
