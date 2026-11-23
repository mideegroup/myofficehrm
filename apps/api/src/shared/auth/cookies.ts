import type { Request, Response } from "express";

/**
 * The two auth cookies (D7 — web = httpOnly cookie + CSRF).
 *
 * `mohr_refresh`: the rotating refresh credential — httpOnly, scoped to
 * `/auth` so it is only sent to the auth surface it belongs to. `Secure`
 * follows `AUTH_COOKIE_SECURE` (off by default so the canonical
 * http:// self-host install works; SaaS/TLS deployments set it — adr/0006).
 *
 * `mohr_csrf`: the CSRF cookie the `X-CSRF-Token` header is verified
 * against — httpOnly too: the client never reads the cookie itself, it
 * receives the derived token in the login/refresh/`/auth/csrf` response
 * body. A cross-site attacker can neither read the cookie nor compute the
 * HMAC-derived header value (CSRF double-submit + sign, adr/0006).
 */
export const REFRESH_COOKIE = "mohr_refresh";
export const CSRF_COOKIE = "mohr_csrf";
export const CSRF_HEADER = "x-csrf-token";

const REFRESH_COOKIE_PATH = "/auth";
const CSRF_COOKIE_PATH = "/";

export interface AuthCookieOptions {
  secure: boolean;
  domain?: string;
}

/** Minimal cookie read — the api parses only these two names. */
export function readCookies(request: Request): Record<string, string> {
  const header = request.headers["cookie"];
  if (header === undefined) return {};
  const out: Record<string, string> = {};
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq === -1) continue;
    const name = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (name !== "") out[name] = value;
  }
  return out;
}

export function refreshCookieValue(request: Request): string | undefined {
  return readCookies(request)[REFRESH_COOKIE];
}

export function csrfCookieValue(request: Request): string | undefined {
  return readCookies(request)[CSRF_COOKIE];
}

export function setRefreshCookie(
  response: Response,
  token: string,
  options: AuthCookieOptions & { maxAgeMs: number },
): void {
  response.cookie(REFRESH_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: options.secure,
    path: REFRESH_COOKIE_PATH,
    maxAge: options.maxAgeMs,
    ...(options.domain === undefined ? {} : { domain: options.domain }),
  });
}

export function setCsrfCookie(
  response: Response,
  value: string,
  options: AuthCookieOptions & { maxAgeMs: number },
): void {
  response.cookie(CSRF_COOKIE, value, {
    httpOnly: true,
    sameSite: "lax",
    secure: options.secure,
    path: CSRF_COOKIE_PATH,
    maxAge: options.maxAgeMs,
    ...(options.domain === undefined ? {} : { domain: options.domain }),
  });
}

export function clearAuthCookies(
  response: Response,
  options: AuthCookieOptions,
): void {
  const base = {
    secure: options.secure,
    ...(options.domain === undefined ? {} : { domain: options.domain }),
  };
  response.clearCookie(REFRESH_COOKIE, { ...base, path: REFRESH_COOKIE_PATH });
  response.clearCookie(CSRF_COOKIE, { ...base, path: CSRF_COOKIE_PATH });
}
