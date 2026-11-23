import type { ExecutionContext } from "@nestjs/common";
import type { ConfigService } from "@nestjs/config";

import type { Env } from "../../shared/config/env.schema.js";
import type { Request, Response } from "express";
import { describe, expect, it } from "vitest";

import { AuthRateLimitGuard } from "./rate-limit.guard.js";
import { AuthRateLimitService } from "./rate-limit.service.js";

/**
 * Auth rate limiting (08 §4): fixed-window per `route × client-ip`;
 * the guard answers 429 RATE_LIMITED + Retry-After on overflow.
 */
function service(max = 3, windowSeconds = 60): AuthRateLimitService {
  const config = {
    get: (key: string) =>
      key === "AUTH_RATE_LIMIT_MAX"
        ? max
        : key === "AUTH_RATE_LIMIT_WINDOW_SECONDS"
          ? windowSeconds
          : undefined,
  } as unknown as ConfigService<Env, true>;
  return new AuthRateLimitService(config);
}

describe("AuthRateLimitService — fixed window", () => {
  it("allows up to max then returns retry-after", () => {
    const limiter = service(3);
    const now = 1_000_000;
    expect(limiter.hit("k", now)).toBeUndefined();
    expect(limiter.hit("k", now)).toBeUndefined();
    expect(limiter.hit("k", now)).toBeUndefined();
    const retry = limiter.hit("k", now);
    expect(retry).toBe(60);
  });

  it("separate keys get separate budgets", () => {
    const limiter = service(1);
    expect(limiter.hit("a")).toBeUndefined();
    expect(limiter.hit("b")).toBeUndefined();
    expect(limiter.hit("a")).toBeGreaterThan(0);
  });

  it("the window resets", () => {
    const limiter = service(1);
    const now = 1_000_000;
    expect(limiter.hit("k", now)).toBeUndefined();
    expect(limiter.hit("k", now)).toBeGreaterThan(0);
    expect(limiter.hit("k", now + 61_000)).toBeUndefined();
  });
});

describe("AuthRateLimitGuard", () => {
  it("throws 429 RATE_LIMITED + Retry-After past the budget", () => {
    const limiter = service(0 + 1);
    const guard = new AuthRateLimitGuard(limiter);
    const headers: Record<string, string> = {};
    const ctx = {
      switchToHttp: () => ({
        getRequest: () =>
          ({
            path: "/auth/login",
            ip: "1.2.3.4",
            route: { path: "/auth/login" },
            headers: {},
          }) as Partial<Request>,
        getResponse: () =>
          ({
            setHeader: (k: string, v: string) => {
              headers[k] = v;
            },
          }) as unknown as Response,
      }),
    } as unknown as ExecutionContext;

    expect(guard.canActivate(ctx)).toBe(true);
    expect(() => guard.canActivate(ctx)).toThrowError(
      expect.objectContaining({ status: 429 }),
    );
    expect(headers["Retry-After"]).toBeDefined();
  });

  it("a spoofed X-Forwarded-For does not mint a fresh bucket — the key is request.ip", () => {
    const limiter = service(1);
    const guard = new AuthRateLimitGuard(limiter);
    const ctxWithXff = (xff: string) =>
      ({
        switchToHttp: () => ({
          getRequest: () =>
            ({
              path: "/auth/login",
              // Socket address stays constant — only the header rotates,
              // which is what an attacker controls on direct connect.
              ip: "1.2.3.4",
              route: { path: "/auth/login" },
              headers: { "x-forwarded-for": xff },
            }) as Partial<Request>,
          getResponse: () => ({ setHeader: () => {} }) as unknown as Response,
        }),
      }) as unknown as ExecutionContext;

    expect(guard.canActivate(ctxWithXff("10.0.0.1"))).toBe(true);
    // Rotating XFF must still hit the SAME `route|ip` bucket → 429.
    expect(() => guard.canActivate(ctxWithXff("10.0.0.2"))).toThrowError(
      expect.objectContaining({ status: 429 }),
    );
    expect(() => guard.canActivate(ctxWithXff("10.0.0.3"))).toThrowError(
      expect.objectContaining({ status: 429 }),
    );
  });
});
