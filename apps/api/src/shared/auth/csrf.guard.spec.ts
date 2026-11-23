import type { ExecutionContext } from "@nestjs/common";
import type { ConfigService } from "@nestjs/config";

import type { Env } from "../config/env.schema.js";
import type { Request } from "express";
import { describe, expect, it } from "vitest";

import { AuthTokenService } from "./auth.tokens.js";
import { CSRF_HEADER } from "./cookies.js";
import { CsrfGuard } from "./csrf.guard.js";

/**
 * CsrfGuard (D7): mutating requests carrying an auth cookie must
 * present `X-CSRF-Token` matching the csrf cookie; bearer-only and
 * safe-method requests pass through.
 */
function tokens(): AuthTokenService {
  const config = {
    get: () => undefined,
  } as unknown as ConfigService<Env, true>;
  return new AuthTokenService(config);
}

function ctxFor(request: Partial<Request>): ExecutionContext {
  return {
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
}

const COOKIE = "csrf-cookie-value";

describe("CsrfGuard", () => {
  const svc = tokens();
  const guard = new CsrfGuard(svc);

  it("passes safe methods regardless of cookies", () => {
    const ctx = ctxFor({
      method: "GET",
      headers: { cookie: `mohr_csrf=${COOKIE}` },
    } as Partial<Request>);
    expect(guard.canActivate(ctx)).toBe(true);
  });

  it("passes mutations with NO auth cookies (bearer/API clients)", () => {
    const ctx = ctxFor({ method: "POST", headers: {} } as Partial<Request>);
    expect(guard.canActivate(ctx)).toBe(true);
  });

  it("passes when the header matches the csrf cookie", () => {
    const token = svc.deriveCsrfToken(COOKIE);
    const ctx = ctxFor({
      method: "POST",
      headers: {
        cookie: `mohr_csrf=${COOKIE}`,
        [CSRF_HEADER]: token,
      },
    } as Partial<Request>);
    expect(guard.canActivate(ctx)).toBe(true);
  });

  it("blocks a missing or forged header (CSRF_FAILED)", () => {
    for (const header of [undefined, "forged-token"]) {
      const ctx = ctxFor({
        method: "POST",
        headers: {
          cookie: `mohr_csrf=${COOKIE}`,
          ...(header === undefined ? {} : { [CSRF_HEADER]: header }),
        },
      } as Partial<Request>);
      expect(() => guard.canActivate(ctx)).toThrowError(
        expect.objectContaining({ status: 403 }),
      );
    }
  });

  it("blocks when only the refresh cookie rides (csrf cookie absent)", () => {
    const ctx = ctxFor({
      method: "POST",
      headers: { cookie: "mohr_refresh=session.secret" },
    } as Partial<Request>);
    expect(() => guard.canActivate(ctx)).toThrowError(
      expect.objectContaining({ status: 403 }),
    );
  });
});
