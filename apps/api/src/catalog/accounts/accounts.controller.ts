import type {
  AccountMeData,
  CsrfTokenData,
  DataEnvelope,
  InviteAcceptData,
  LoginResultData,
  MembershipView,
  MfaEnrollData,
  PlatformTokensData,
  SelectTenantData,
  SetDefaultTenantData,
} from "@myofficehrm/contracts";
import {
  Body,
  Controller,
  Get,
  Inject,
  Post,
  Put,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Request, Response } from "express";

import {
  changePasswordBody,
  emailChangeConfirmBody,
  emailChangeRequestBody,
  emailVerifyBody,
  inviteAcceptBody,
  loginBody,
  logoutBody,
  mfaConfirmBody,
  mfaDisableBody,
  mfaStepUpBody,
  mfaVerifyBody,
  parseBody,
  passwordResetBody,
  passwordResetRequestBody,
  recoveryEmailAddBody,
  recoveryEmailRemoveBody,
  refreshBody,
  selectTenantBody,
  setDefaultTenantBody,
} from "../../shared/auth/auth.dto.js";
import {
  AuthTokenService,
  REFRESH_TOKEN_TTL_DAYS,
} from "../../shared/auth/auth.tokens.js";
import {
  clearAuthCookies,
  refreshCookieValue,
  setCsrfCookie,
  setRefreshCookie,
  type AuthCookieOptions,
} from "../../shared/auth/cookies.js";
import {
  CurrentAccount,
  PlatformScope,
  Public,
} from "../../shared/auth/decorators.js";
import { unauthenticated } from "../../shared/auth/errors.js";
import type {
  AuthedRequest,
  PlatformPrincipal,
} from "../../shared/auth/principal.js";
import { AuthRateLimitGuard } from "../../shared/auth/rate-limit.guard.js";
import { requestIdOf, requestMeta } from "../../shared/auth/request-meta.js";
import type { Env } from "../../shared/config/env.schema.js";
import type { RequestWithId } from "../../shared/request-id/request-id.interceptor.js";
import {
  AccountAuthService,
  type IssuedPlatformTokens,
} from "./account-auth.service.js";
import { AccountEmailService } from "./account-email.service.js";
import { AccountMfaService } from "./account-mfa.service.js";
import { AccountTokenService } from "./account-token.service.js";
import { InviteAcceptService } from "./invite-accept.service.js";
import { TenantEntryService } from "./tenant-entry.service.js";
import { findAccountById } from "@myofficehrm/db-catalog";
import type { PlatformExecutor } from "@myofficehrm/db-catalog";
import { PLATFORM_EXECUTOR } from "../platform-executor.js";

/**
 * The global Account surface (adr/0008, `13` §4) — every route is
 * `@PlatformScope()`: no tenant context, `aud=platform` tokens only.
 *
 * Unauthenticated (each carries its own credential — password, refresh
 * credential, MFA challenge, account/invite token): login, mfa/verify,
 * refresh, logout, csrf, password-reset/*, email/verify, invite/accept.
 * The credential routes ride `AuthRateLimitGuard` (the in-process
 * front-line throttle; progressive lockout is the persistent layer).
 *
 * Platform-authenticated: account, memberships, default-tenant,
 * select-tenant, change-password, email/request-verify,
 * mfa/enroll|confirm|disable|step-up.
 *
 * Web clients: login/refresh/mfa-verify set the `mohr_refresh` httpOnly
 * cookie + `mohr_csrf` and return the derived `csrfToken`; the body never
 * carries the refresh credential on the cookie path. BFF/mobile opt into
 * `tokenTransport: "body"`; a presented `mohr_refresh` cookie always
 * wins (spec 13 §4).
 */
@PlatformScope()
@Controller("auth")
export class AccountsController {
  private readonly cookieOptions: AuthCookieOptions;

  constructor(
    @Inject(AccountAuthService) private readonly auth: AccountAuthService,
    @Inject(AccountMfaService) private readonly mfa: AccountMfaService,
    @Inject(AccountTokenService)
    private readonly accountTokens: AccountTokenService,
    @Inject(AccountEmailService)
    private readonly accountEmails: AccountEmailService,
    @Inject(TenantEntryService) private readonly entry: TenantEntryService,
    @Inject(InviteAcceptService) private readonly invites: InviteAcceptService,
    @Inject(AuthTokenService) private readonly tokens: AuthTokenService,
    @Inject(PLATFORM_EXECUTOR) private readonly platform: PlatformExecutor,
    @Inject(ConfigService) config: ConfigService<Env, true>,
  ) {
    const domain = config.get("AUTH_COOKIE_DOMAIN", { infer: true });
    this.cookieOptions = {
      secure: config.get("AUTH_COOKIE_SECURE", { infer: true }),
      ...(domain === undefined ? {} : { domain }),
    };
  }

  // ── Unauthenticated (credential-carrying) ───────────────────────────

  @Public()
  @UseGuards(AuthRateLimitGuard)
  @Post("login")
  async login(
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
    @Res({ passthrough: true }) response: Response,
  ): Promise<DataEnvelope<LoginResultData>> {
    const input = parseBody(loginBody, body);
    const outcome = await this.auth.login(
      { email: input.email, password: input.password },
      requestMeta(request, input.deviceInfo),
    );
    if (outcome.mfaRequired) {
      return {
        data: {
          mfaRequired: true,
          mfaChallenge: outcome.mfaChallenge,
          mfaChallengeExpiresIn: outcome.mfaChallengeExpiresIn,
        },
        requestId: requestIdOf(request),
      };
    }
    return {
      data: {
        mfaRequired: false,
        ...this.deliver(
          request,
          response,
          outcome.issued,
          input.tokenTransport,
        ),
      },
      requestId: requestIdOf(request),
    };
  }

  @Public()
  @UseGuards(AuthRateLimitGuard)
  @Post("mfa/verify")
  async mfaVerify(
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
    @Res({ passthrough: true }) response: Response,
  ): Promise<DataEnvelope<PlatformTokensData>> {
    const input = parseBody(mfaVerifyBody, body);
    const issued = await this.mfa.verifyChallenge(
      {
        challenge: input.challenge,
        ...(input.code === undefined ? {} : { code: input.code }),
        ...(input.recoveryCode === undefined
          ? {}
          : { recoveryCode: input.recoveryCode }),
      },
      requestMeta(request),
    );
    return {
      data: this.deliver(request, response, issued, input.tokenTransport),
      requestId: requestIdOf(request),
    };
  }

  @Public()
  @UseGuards(AuthRateLimitGuard)
  @Post("refresh")
  async refresh(
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
    @Res({ passthrough: true }) response: Response,
  ): Promise<DataEnvelope<PlatformTokensData>> {
    const input = parseBody(refreshBody, body ?? {});
    const cookie = refreshCookieValue(request);
    if (cookie !== undefined) {
      // Cookie path: the httpOnly credential is authoritative — a body
      // token is never preferred and never echoed (S4).
      const issued = await this.auth.refresh(cookie, requestMeta(request));
      this.setAuthCookies(response, issued);
      return { data: cookieTokens(issued), requestId: requestIdOf(request) };
    }
    if (input.refreshToken === undefined) {
      throw unauthenticated("No refresh credential presented");
    }
    const issued = await this.auth.refresh(
      input.refreshToken,
      requestMeta(request),
    );
    return { data: issued.tokens, requestId: requestIdOf(request) };
  }

  /** Global sign-out — deliberately unauthenticated: the refresh
   *  credential (or a live platform bearer) is itself the authority. */
  @Public()
  @Post("logout")
  async logout(
    @Body() body: unknown,
    @Req() request: AuthedRequest & Request,
    @Res({ passthrough: true }) response: Response,
  ): Promise<DataEnvelope<{ ok: true }>> {
    const input = parseBody(logoutBody, body ?? {});
    const presented = refreshCookieValue(request) ?? input.refreshToken;
    await this.auth.logout(
      {
        ...(presented === undefined ? {} : { refreshToken: presented }),
        ...(request.platformPrincipal === undefined
          ? {}
          : { platformSessionId: request.platformPrincipal.platformSessionId }),
      },
      requestMeta(request),
    );
    clearAuthCookies(response, this.cookieOptions);
    return { data: { ok: true }, requestId: requestIdOf(request) };
  }

  /** (Re-)mints the CSRF pair — the entry point for a fresh page load
   *  that has the refresh cookie but lost the in-memory token. */
  @Public()
  @Get("csrf")
  csrf(
    @Req() request: Request & RequestWithId,
    @Res({ passthrough: true }) response: Response,
  ): DataEnvelope<CsrfTokenData> {
    const csrf = this.tokens.issueCsrfMaterial();
    setCsrfCookie(response, csrf.cookieValue, {
      ...this.cookieOptions,
      maxAgeMs: REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000,
    });
    return {
      data: { csrfToken: csrf.csrfToken },
      requestId: requestIdOf(request),
    };
  }

  @Public()
  @UseGuards(AuthRateLimitGuard)
  @Post("password-reset/request")
  async passwordResetRequest(
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ): Promise<DataEnvelope<{ ok: true }>> {
    const input = parseBody(passwordResetRequestBody, body);
    await this.accountTokens.requestPasswordReset(
      input.email,
      requestMeta(request),
    );
    return { data: { ok: true }, requestId: requestIdOf(request) };
  }

  @Public()
  @UseGuards(AuthRateLimitGuard)
  @Post("password-reset/confirm")
  async passwordResetConfirm(
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ): Promise<DataEnvelope<{ ok: true }>> {
    const input = parseBody(passwordResetBody, body);
    await this.accountTokens.resetPassword(
      { token: input.token, newPassword: input.newPassword },
      requestMeta(request),
    );
    return { data: { ok: true }, requestId: requestIdOf(request) };
  }

  @Public()
  @Post("email/verify")
  async emailVerify(
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ): Promise<DataEnvelope<{ ok: true }>> {
    const input = parseBody(emailVerifyBody, body);
    await this.accountTokens.verifyEmail(input.token, requestMeta(request));
    return { data: { ok: true }, requestId: requestIdOf(request) };
  }

  /** Email-change confirm — public, token-carrying. One platform
   *  transaction moves the primary row to the verified new address. */
  @Public()
  @UseGuards(AuthRateLimitGuard)
  @Post("email/change/confirm")
  async emailChangeConfirm(
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ): Promise<DataEnvelope<{ ok: true }>> {
    const input = parseBody(emailChangeConfirmBody, body);
    await this.accountEmails.confirmEmailChange(
      input.token,
      requestMeta(request),
    );
    return { data: { ok: true }, requestId: requestIdOf(request) };
  }

  /** Invite accept — a signed-in caller links the current Account; a
   *  new person creates one (the token proves the address). */
  @Public()
  @UseGuards(AuthRateLimitGuard)
  @Post("invite/accept")
  async inviteAccept(
    @Body() body: unknown,
    @Req() request: AuthedRequest & Request,
  ): Promise<DataEnvelope<InviteAcceptData>> {
    const input = parseBody(inviteAcceptBody, body);
    const data = await this.invites.accept(
      {
        token: input.token,
        ...(input.password === undefined ? {} : { password: input.password }),
        ...(input.displayName === undefined
          ? {}
          : { displayName: input.displayName }),
      },
      request.platformPrincipal,
      requestMeta(request),
    );
    return { data, requestId: requestIdOf(request) };
  }

  // ── Platform-authenticated (aud=platform) ───────────────────────────

  @Get("account")
  async account(
    @CurrentAccount() principal: PlatformPrincipal,
    @Req() request: RequestWithId,
  ): Promise<DataEnvelope<AccountMeData>> {
    const account = await this.platform.run((db) =>
      findAccountById(db, principal.accountId),
    );
    if (account === undefined)
      throw unauthenticated("Session expired or revoked");
    return {
      data: {
        account: await this.auth.accountView(account),
        memberships: await this.auth.membershipViews(account.id),
        defaultTenantId: account.defaultTenantId,
        mfaVerified: principal.mfaVerifiedAt !== null,
      },
      requestId: requestIdOf(request),
    };
  }

  @Get("memberships")
  async memberships(
    @CurrentAccount() principal: PlatformPrincipal,
    @Req() request: RequestWithId,
  ): Promise<DataEnvelope<MembershipView[]>> {
    return {
      data: await this.auth.membershipViews(principal.accountId),
      requestId: requestIdOf(request),
    };
  }

  /** Pin the default-tenant preference — index-validated account
   *  self-service, never tenant authorization or an entry bypass. */
  @Put("default-tenant")
  async setDefaultTenant(
    @CurrentAccount() principal: PlatformPrincipal,
    @Body() body: unknown,
    @Req() request: RequestWithId,
  ): Promise<DataEnvelope<SetDefaultTenantData>> {
    const input = parseBody(setDefaultTenantBody, body);
    const defaultTenantId = await this.auth.pinDefaultTenant(
      principal.accountId,
      input.tenantId,
    );
    return { data: { defaultTenantId }, requestId: requestIdOf(request) };
  }

  @UseGuards(AuthRateLimitGuard)
  @Post("select-tenant")
  async selectTenant(
    @CurrentAccount() principal: PlatformPrincipal,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ): Promise<DataEnvelope<SelectTenantData>> {
    const input = parseBody(selectTenantBody, body);
    const data = await this.entry.selectTenant(
      principal,
      {
        tenantId: input.tenantId,
        ...(input.tenantSessionId === undefined
          ? {}
          : { tenantSessionId: input.tenantSessionId }),
      },
      requestMeta(request),
    );
    return { data, requestId: requestIdOf(request) };
  }

  /** Account password change — every platform session (and so every
   *  tenant session) dies; the caller gets a fresh platform session. */
  @Post("change-password")
  async changePassword(
    @CurrentAccount() principal: PlatformPrincipal,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
    @Res({ passthrough: true }) response: Response,
  ): Promise<DataEnvelope<PlatformTokensData>> {
    const input = parseBody(changePasswordBody, body);
    const issued = await this.auth.changePassword(
      principal,
      {
        currentPassword: input.currentPassword,
        newPassword: input.newPassword,
      },
      requestMeta(request),
    );
    return {
      data: this.deliver(request, response, issued, undefined),
      requestId: requestIdOf(request),
    };
  }

  @Post("email/request-verify")
  async emailRequestVerify(
    @CurrentAccount() principal: PlatformPrincipal,
    @Req() request: Request & RequestWithId,
  ): Promise<DataEnvelope<{ ok: true }>> {
    await this.accountTokens.requestEmailVerify(
      principal,
      requestMeta(request),
    );
    return { data: { ok: true }, requestId: requestIdOf(request) };
  }

  /** Primary-email change request — re-authenticated (password +
   *  fresh MFA when enrolled). The verification link goes to the NEW
   *  address; the OLD address receives an informational notice — no
   *  action link exists. */
  @UseGuards(AuthRateLimitGuard)
  @Post("email/change/request")
  async emailChangeRequest(
    @CurrentAccount() principal: PlatformPrincipal,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ): Promise<DataEnvelope<{ ok: true }>> {
    const input = parseBody(emailChangeRequestBody, body);
    await this.accountEmails.requestEmailChange(
      principal,
      {
        newEmail: input.newEmail,
        password: input.password,
        ...(input.code === undefined ? {} : { code: input.code }),
        ...(input.recoveryCode === undefined
          ? {}
          : { recoveryCode: input.recoveryCode }),
      },
      requestMeta(request),
    );
    return { data: { ok: true }, requestId: requestIdOf(request) };
  }

  /** Recovery-email add/replace — re-authenticated; the row starts
   *  unverified and the verification link rides the ordinary
   *  emailVerify flow. The PRIMARY address is notified. */
  @UseGuards(AuthRateLimitGuard)
  @Post("recovery-email")
  async recoveryEmailAdd(
    @CurrentAccount() principal: PlatformPrincipal,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ): Promise<DataEnvelope<{ ok: true }>> {
    const input = parseBody(recoveryEmailAddBody, body);
    await this.accountEmails.setRecoveryEmail(
      principal,
      {
        email: input.email,
        password: input.password,
        ...(input.code === undefined ? {} : { code: input.code }),
        ...(input.recoveryCode === undefined
          ? {}
          : { recoveryCode: input.recoveryCode }),
      },
      requestMeta(request),
    );
    return { data: { ok: true }, requestId: requestIdOf(request) };
  }

  /** Recovery-email removal — re-authenticated; the primary address is
   *  notified. */
  @UseGuards(AuthRateLimitGuard)
  @Post("recovery-email/remove")
  async recoveryEmailRemove(
    @CurrentAccount() principal: PlatformPrincipal,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ): Promise<DataEnvelope<{ ok: true }>> {
    const input = parseBody(recoveryEmailRemoveBody, body);
    await this.accountEmails.removeRecoveryEmail(
      principal,
      {
        password: input.password,
        ...(input.code === undefined ? {} : { code: input.code }),
        ...(input.recoveryCode === undefined
          ? {}
          : { recoveryCode: input.recoveryCode }),
      },
      requestMeta(request),
    );
    return { data: { ok: true }, requestId: requestIdOf(request) };
  }

  @Post("mfa/enroll")
  async mfaEnroll(
    @CurrentAccount() principal: PlatformPrincipal,
    @Req() request: Request & RequestWithId,
  ): Promise<DataEnvelope<MfaEnrollData>> {
    const data = await this.mfa.enroll(principal, requestMeta(request));
    return { data, requestId: requestIdOf(request) };
  }

  @UseGuards(AuthRateLimitGuard)
  @Post("mfa/confirm")
  async mfaConfirm(
    @CurrentAccount() principal: PlatformPrincipal,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ): Promise<DataEnvelope<{ ok: true }>> {
    const input = parseBody(mfaConfirmBody, body);
    await this.mfa.confirm(principal, input.code, requestMeta(request));
    return { data: { ok: true }, requestId: requestIdOf(request) };
  }

  @UseGuards(AuthRateLimitGuard)
  @Post("mfa/disable")
  async mfaDisable(
    @CurrentAccount() principal: PlatformPrincipal,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ): Promise<DataEnvelope<{ ok: true }>> {
    const input = parseBody(mfaDisableBody, body);
    await this.mfa.disable(
      principal,
      {
        password: input.password,
        ...(input.code === undefined ? {} : { code: input.code }),
        ...(input.recoveryCode === undefined
          ? {}
          : { recoveryCode: input.recoveryCode }),
      },
      requestMeta(request),
    );
    return { data: { ok: true }, requestId: requestIdOf(request) };
  }

  @UseGuards(AuthRateLimitGuard)
  @Post("mfa/step-up")
  async mfaStepUp(
    @CurrentAccount() principal: PlatformPrincipal,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ): Promise<DataEnvelope<{ ok: true }>> {
    const input = parseBody(mfaStepUpBody, body);
    await this.mfa.stepUp(
      principal,
      {
        challenge: input.challenge,
        ...(input.code === undefined ? {} : { code: input.code }),
        ...(input.recoveryCode === undefined
          ? {}
          : { recoveryCode: input.recoveryCode }),
      },
      requestMeta(request),
    );
    return { data: { ok: true }, requestId: requestIdOf(request) };
  }

  // ── Cookie plumbing ────────────────────────────────────────────────

  /**
   * The recorded transport rule (S4): `tokenTransport: "body"` keeps the
   * refresh credential in the body and sets no refresh cookie — UNLESS
   * the request already carries `mohr_refresh`, in which case the cookie
   * path wins unconditionally.
   */
  private deliver(
    request: Request,
    response: Response,
    issued: IssuedPlatformTokens,
    tokenTransport: "body" | undefined,
  ): PlatformTokensData {
    if (
      tokenTransport === "body" &&
      refreshCookieValue(request) === undefined
    ) {
      return issued.tokens;
    }
    this.setAuthCookies(response, issued);
    return cookieTokens(issued);
  }

  private setAuthCookies(
    response: Response,
    issued: IssuedPlatformTokens,
  ): void {
    const maxAgeMs = REFRESH_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000;
    setRefreshCookie(response, issued.refreshToken, {
      ...this.cookieOptions,
      maxAgeMs,
    });
    setCsrfCookie(response, issued.csrfCookieValue, {
      ...this.cookieOptions,
      maxAgeMs,
    });
  }
}

/** Cookie-path token body (S4): the raw refresh credential never leaves
 *  the api on a response that set `mohr_refresh`. */
function cookieTokens(issued: IssuedPlatformTokens): PlatformTokensData {
  const tokens = { ...issued.tokens };
  delete tokens.refreshToken;
  return tokens;
}
