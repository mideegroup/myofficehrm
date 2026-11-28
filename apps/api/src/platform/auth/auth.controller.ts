import type {
  CsrfTokenData,
  DataEnvelope,
  LoginResultData,
  MeData,
  MfaEnrollData,
} from "@myofficehrm/contracts";
import {
  Body,
  Controller,
  Get,
  Inject,
  Post,
  Req,
  Res,
  UseGuards,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import type { Request, Response } from "express";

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
import { unauthenticated } from "../../shared/auth/errors.js";
import {
  CurrentUser,
  Public,
  RequiresPermissions,
} from "../../shared/auth/decorators.js";
import type { AuthPrincipal } from "../../shared/auth/principal.js";
import type { Env } from "../../shared/config/env.schema.js";
import {
  resolveRequestId,
  type RequestWithId,
} from "../../shared/request-id/request-id.interceptor.js";
import {
  changePasswordBody,
  emailVerifyBody,
  inviteAcceptBody,
  inviteBody,
  loginBody,
  logoutBody,
  mfaConfirmBody,
  mfaVerifyBody,
  parseBody,
  passwordResetBody,
  passwordResetRequestBody,
  refreshBody,
} from "./auth.dto.js";
import {
  AuthService,
  type IssuedTokens,
  type RequestMeta,
} from "./auth.service.js";
import { MfaService } from "./mfa.service.js";
import { AuthRateLimitGuard } from "./rate-limit.guard.js";
import { UserTokenService } from "./user-token.service.js";

/**
 * The auth surface (P1-T4 — `13` §4 + D7's two client flows):
 *
 * Route posture — every route is tenant-resolved (the middleware ran);
 * `@Public()` marks "no session required", never "no tenant":
 * - **Unauthenticated-but-resolved**: login, refresh, logout,
 *   password-reset request/confirm, invite-accept, email-verify,
 *   mfa-verify, csrf — each carries its own credential (password,
 *   refresh token, user-token, mfa challenge). The credential routes
 *   get `AuthRateLimitGuard`.
 * - **Authenticated**: me, change-password, email/request-verify,
 *   mfa/enroll, mfa/confirm, invite (permission-gated `user:invite`).
 *
 * `logout` is deliberately unauthenticated: the refresh credential is
 * itself the authority to end its session — requiring an unexpired
 * access token to sign out buys nothing and strands expiring sessions.
 * The global `CsrfGuard` still forces `X-CSRF-Token` when the cookie
 * flow is in play.
 *
 * Web clients: login/refresh set the `mohr_refresh` httpOnly cookie +
 * `mohr_csrf` cookie and return the derived `csrfToken`; subsequent
 * mutating calls send `X-CSRF-Token`. The cookie flow NEVER returns
 * `refreshToken` in the response body (review 2026-11-28 S4 — D7's
 * httpOnly rationale is defeated the moment a same-origin script can
 * read a 30-day credential that works off-origin).
 *
 * BFF/mobile clients opt into the body credential explicitly:
 * `tokenTransport: "body"` on login/mfa-verify keeps `refreshToken`
 * in the body and sets no refresh cookie, so the client's refreshes
 * stay on the body path (`13` §4's recorded token flow). A presented
 * `mohr_refresh` cookie always forces the cookie path — on
 * `/auth/refresh` the cookie credential wins over any body token, and
 * the flag cannot re-open the body-credential hole on a
 * cookie-carrying request.
 */
@Controller("auth")
export class AuthController {
  private readonly cookieOptions: AuthCookieOptions;

  constructor(
    @Inject(AuthService) private readonly auth: AuthService,
    @Inject(UserTokenService) private readonly userTokens: UserTokenService,
    @Inject(MfaService) private readonly mfa: MfaService,
    @Inject(AuthTokenService) private readonly tokens: AuthTokenService,
    @Inject(ConfigService)
    config: ConfigService<Env, true>,
  ) {
    const domain = config.get("AUTH_COOKIE_DOMAIN", { infer: true });
    this.cookieOptions = {
      secure: config.get("AUTH_COOKIE_SECURE", { infer: true }),
      ...(domain === undefined ? {} : { domain }),
    };
  }

  // ── Public (tenant-resolved, credential-carrying) ───────────────────

  @Public()
  @UseGuards(AuthRateLimitGuard)
  @Post("login")
  async login(
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
    @Res({ passthrough: true }) response: Response,
  ): Promise<DataEnvelope<LoginResultData>> {
    const input = parseBody(loginBody, body);
    const meta = requestMeta(request);
    const outcome = await this.auth.login(
      {
        email: input.email,
        password: input.password,
        ...(input.deviceInfo === undefined
          ? {}
          : { deviceInfo: input.deviceInfo }),
      },
      meta,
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
    if (this.bodyTransport(request, input.tokenTransport)) {
      return {
        data: { mfaRequired: false, ...outcome.issued.tokens },
        requestId: requestIdOf(request),
      };
    }
    this.setAuthCookies(response, outcome.issued);
    return {
      data: { mfaRequired: false, ...cookieTokens(outcome.issued) },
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
  ): Promise<DataEnvelope<IssuedTokens["tokens"]>> {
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
    // Body path (BFF/mobile): no cookie was ever set — the rotated
    // credential continues in the body. No cookies are minted.
    const issued = await this.auth.refresh(
      input.refreshToken,
      requestMeta(request),
    );
    return { data: issued.tokens, requestId: requestIdOf(request) };
  }

  @Public()
  @Post("logout")
  async logout(
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
    @Res({ passthrough: true }) response: Response,
  ): Promise<DataEnvelope<{ ok: true }>> {
    const input = parseBody(logoutBody, body ?? {});
    const presented = refreshCookieValue(request) ?? input.refreshToken;
    await this.auth.logout(presented, requestMeta(request));
    clearAuthCookies(response, this.cookieOptions);
    return { data: { ok: true }, requestId: requestIdOf(request) };
  }

  @Public()
  @UseGuards(AuthRateLimitGuard)
  @Post("password-reset/request")
  async passwordResetRequest(
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ): Promise<DataEnvelope<{ ok: true }>> {
    const input = parseBody(passwordResetRequestBody, body);
    await this.userTokens.requestPasswordReset(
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
    await this.userTokens.resetPassword(
      { token: input.token, newPassword: input.newPassword },
      requestMeta(request),
    );
    return { data: { ok: true }, requestId: requestIdOf(request) };
  }

  @Public()
  @UseGuards(AuthRateLimitGuard)
  @Post("invite/accept")
  async inviteAccept(
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ): Promise<DataEnvelope<{ ok: true }>> {
    const input = parseBody(inviteAcceptBody, body);
    await this.userTokens.acceptInvite(
      {
        token: input.token,
        password: input.password,
        displayName: input.displayName,
      },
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
    await this.userTokens.verifyEmail(input.token, requestMeta(request));
    return { data: { ok: true }, requestId: requestIdOf(request) };
  }

  @Public()
  @UseGuards(AuthRateLimitGuard)
  @Post("mfa/verify")
  async mfaVerify(
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
    @Res({ passthrough: true }) response: Response,
  ): Promise<DataEnvelope<IssuedTokens["tokens"]>> {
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
    if (this.bodyTransport(request, input.tokenTransport)) {
      return { data: issued.tokens, requestId: requestIdOf(request) };
    }
    this.setAuthCookies(response, issued);
    return { data: cookieTokens(issued), requestId: requestIdOf(request) };
  }

  /**
   * (Re-)mints the CSRF pair: sets `mohr_csrf` and returns the matching
   * `X-CSRF-Token` value — the entry point for a fresh page load that
   * has the refresh cookie but lost the in-memory token.
   */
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

  // ── Authenticated ───────────────────────────────────────────────────

  @Get("me")
  me(
    @CurrentUser() principal: AuthPrincipal,
    @Req() request: RequestWithId,
  ): DataEnvelope<MeData> {
    return { data: this.auth.me(principal), requestId: requestIdOf(request) };
  }

  @Post("change-password")
  async changePassword(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ): Promise<DataEnvelope<{ ok: true }>> {
    const input = parseBody(changePasswordBody, body);
    await this.auth.changePassword(
      principal,
      {
        currentPassword: input.currentPassword,
        newPassword: input.newPassword,
      },
      requestMeta(request),
    );
    return { data: { ok: true }, requestId: requestIdOf(request) };
  }

  @Post("email/request-verify")
  async emailRequestVerify(
    @CurrentUser() principal: AuthPrincipal,
    @Req() request: Request & RequestWithId,
  ): Promise<DataEnvelope<{ ok: true }>> {
    await this.userTokens.requestEmailVerify(principal, requestMeta(request));
    return { data: { ok: true }, requestId: requestIdOf(request) };
  }

  @Post("mfa/enroll")
  async mfaEnroll(
    @CurrentUser() principal: AuthPrincipal,
    @Req() request: Request & RequestWithId,
  ): Promise<DataEnvelope<MfaEnrollData>> {
    const data = await this.mfa.enroll(principal, requestMeta(request));
    return { data, requestId: requestIdOf(request) };
  }

  @Post("mfa/confirm")
  async mfaConfirm(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ): Promise<DataEnvelope<{ ok: true }>> {
    const input = parseBody(mfaConfirmBody, body);
    await this.mfa.confirm(principal, input.code, requestMeta(request));
    return { data: { ok: true }, requestId: requestIdOf(request) };
  }

  @RequiresPermissions("user:invite")
  @Post("invite")
  async invite(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ): Promise<DataEnvelope<{ ok: true }>> {
    const input = parseBody(inviteBody, body);
    await this.userTokens.invite(
      principal,
      { email: input.email, displayName: input.displayName },
      requestMeta(request),
    );
    return { data: { ok: true }, requestId: requestIdOf(request) };
  }

  // ── Cookie plumbing ────────────────────────────────────────────────

  /**
   * The recorded BFF/mobile opt-in (S4): `tokenTransport: "body"`
   * keeps the refresh credential in the response body and no refresh
   * cookie is set — UNLESS the request already carries `mohr_refresh`,
   * in which case the cookie path wins unconditionally: the flag can
   * never smuggle the credential onto a cookie-carrying request.
   */
  private bodyTransport(
    request: Request,
    tokenTransport: "body" | undefined,
  ): boolean {
    return (
      tokenTransport === "body" && refreshCookieValue(request) === undefined
    );
  }

  private setAuthCookies(response: Response, issued: IssuedTokens): void {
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

/**
 * Cookie-path token body (S4): the raw refresh credential never
 * leaves the api on a response that set `mohr_refresh` — it rides the
 * httpOnly cookie. `IssuedTokens.tokens` keeps the field server-side
 * (the cookie setter + the specs read it from `IssuedTokens`).
 */
function cookieTokens(issued: IssuedTokens): IssuedTokens["tokens"] {
  const tokens = { ...issued.tokens };
  delete tokens.refreshToken;
  return tokens;
}

function requestMeta(request: Request): RequestMeta {
  const ua = request.headers["user-agent"];
  // `request.ip` honors XFF only under a configured `trust proxy` —
  // telemetry records the socket address rather than attacker-chosen
  // header bytes on direct-connect installs.
  const ip = request.ip;
  const requestId = requestIdOf(request);
  return {
    ...(ip === undefined || ip === "" ? {} : { ip }),
    ...(ua === undefined ? {} : { userAgent: ua }),
    requestId,
  };
}

function requestIdOf(request: RequestWithId): string {
  return request.requestId ?? resolveRequestId(request);
}
