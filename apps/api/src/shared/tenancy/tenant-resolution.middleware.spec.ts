import { Logger } from "@nestjs/common";
import type { NextFunction, Request, Response } from "express";
import { describe, expect, it, vi } from "vitest";

import type { TenantId } from "@myofficehrm/types";

import { TenantContext } from "./tenant-context.js";
import { TenantResolutionMiddleware } from "./tenant-resolution.middleware.js";
import type { TenantResolver } from "./tenant-resolver.js";
import { TenantUnresolvedError } from "./tenant-resolver.js";

const HOST_TENANT = "00000000-0000-4000-8000-00000000000a" as TenantId;
const SPOOFED_TENANT = "00000000-0000-4000-8000-00000000000b" as TenantId;

function requestWith(headers: Record<string, string>): Request {
  return { headers } as unknown as Request;
}

function middleware(resolve: TenantResolver["resolve"]) {
  const context = new TenantContext();
  const resolver = { resolve } as unknown as TenantResolver;
  const mw = new TenantResolutionMiddleware(resolver, context);
  return { mw, context };
}

describe("TenantResolutionMiddleware (spec 02 §4 — server-side resolution only)", () => {
  it("establishes the resolved context around the rest of the pipeline", async () => {
    const { mw, context } = middleware(async () => ({
      tenantId: HOST_TENANT,
      slug: "acme",
      source: "subdomain" as const,
    }));
    const next = vi.fn(() => {
      // Everything downstream runs inside the ALS scope.
      expect(context.get()?.tenantId).toBe(HOST_TENANT);
    });

    await mw.use(
      requestWith({ host: "acme.example.com" }),
      {} as Response,
      next as NextFunction,
    );
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("spoofed-context: a browser-supplied x-tenant-id is ignored — the host-derived tenant wins (00 §3)", async () => {
    const warn = vi
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => {});
    const resolve = vi.fn(async () => ({
      tenantId: HOST_TENANT,
      slug: "acme" as const,
      source: "subdomain" as const,
    }));
    const { mw, context } = middleware(resolve);
    const next = vi.fn(() => {
      expect(context.get()?.tenantId).toBe(HOST_TENANT);
      expect(context.get()?.tenantId).not.toBe(SPOOFED_TENANT);
    });

    await mw.use(
      requestWith({
        host: "acme.example.com",
        "x-tenant-id": SPOOFED_TENANT,
        "x-tenant-slug": "attacker-org",
      }),
      {} as Response,
      next as NextFunction,
    );

    expect(next).toHaveBeenCalledTimes(1);
    // The resolver was consulted with the Host header only — the spoofed
    // headers never entered resolution (there is no parameter for them).
    expect(resolve).toHaveBeenCalledWith("acme.example.com");
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("unresolvable tenant forwards the canon-envelope error and never sets context (fail closed)", async () => {
    const { mw, context } = middleware(async () => {
      throw new TenantUnresolvedError();
    });
    const next = vi.fn();

    await mw.use(
      requestWith({ host: "ghost.example.com" }),
      {} as Response,
      next as NextFunction,
    );

    expect(next).toHaveBeenCalledTimes(1);
    expect(next.mock.calls[0]?.[0]).toBeInstanceOf(TenantUnresolvedError);
    expect(context.get()).toBeUndefined();
  });
});
