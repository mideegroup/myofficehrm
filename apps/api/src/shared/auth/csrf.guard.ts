import type { CanActivate, ExecutionContext } from "@nestjs/common";
import { Inject, Injectable } from "@nestjs/common";
import type { Request } from "express";

import { AuthTokenService } from "./auth.tokens.js";
import { CSRF_HEADER, csrfCookieValue, refreshCookieValue } from "./cookies.js";
import { csrfFailed } from "./errors.js";

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * CSRF enforcement for the cookie flows (D7 — httpOnly cookie + CSRF):
 * when a mutating request carries either auth cookie, `X-CSRF-Token`
 * must equal `HMAC-SHA256(secret, "csrf:" + csrfCookie)` — the token the
 * `/auth/csrf`, login, and refresh responses hand out.
 *
 * Cookie-authenticated calls are the only CSRF surface: requests with
 * NO auth cookies skip the check (a bearer-token BFF/mobile client is
 * unforgeable cross-origin — an attacker can't set Authorization), and
 * mutating bodies are `application/json` only, which a cross-site form
 * can't send without a preflight the absent CORS policy refuses
 * anyway. `SameSite=Lax` on both cookies is the second layer — the
 * token check exists for older clients and defence in depth.
 */
@Injectable()
export class CsrfGuard implements CanActivate {
  constructor(
    @Inject(AuthTokenService)
    private readonly tokens: AuthTokenService,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();
    if (SAFE_METHODS.has(request.method)) return true;

    const csrfCookie = csrfCookieValue(request);
    const refreshCookie = refreshCookieValue(request);
    // No auth cookies → bearer/API client; CSRF is not applicable.
    if (csrfCookie === undefined && refreshCookie === undefined) return true;

    if (csrfCookie === undefined) throw csrfFailed();

    const header = request.headers[CSRF_HEADER];
    const presented = Array.isArray(header) ? header[0] : header;
    if (
      presented === undefined ||
      !this.tokens.verifyCsrfToken(csrfCookie, presented)
    ) {
      throw csrfFailed();
    }
    return true;
  }
}
