import { HttpException, Logger } from "@nestjs/common";
import type { ConfigService } from "@nestjs/config";
import type { NextFunction, Request, Response } from "express";
import { describe, expect, it, vi } from "vitest";

import type { TenantId } from "@myofficehrm/types";

import { AuthTokenService } from "../auth/auth.tokens.js";
import type { Env } from "../config/env.schema.js";
import {
  TENANT_RESOLUTION_FAILED,
  TenantContext,
  type TenantContextValue,
} from "./tenant-context.js";
import { TenantResolutionMiddleware } from "./tenant-resolution.middleware.js";
import type { TenantResolver } from "./tenant-resolver.js";

const HOST_TENANT = "00000000-0000-4000-8000-00000000000a" as TenantId;
const SPOOFED_TENANT = "00000000-0000-4000-8000-00000000000b" as TenantId;
const TOKEN_TENANT = "00000000-0000-4000-8000-00000000000c" as TenantId;

const tokens = new AuthTokenService({
  get: () => "spec-secret-".padEnd(48, "x"),
} as unknown as ConfigService<Env, true>);

function requestWith(headers: Record<string, string>): Request {
  return { headers, query: {}, path: "/api/x" } as unknown as Request;
}

type HostOutcome = Awaited<ReturnType<TenantResolver["resolveHost"]>>;

function middleware(
  resolveHost: (host: string | undefined) => Promise<HostOutcome>,
  resolveTokenTenant: (
    tid: string,
  ) => Promise<TenantContextValue | undefined> = async (tid) => ({
    tenantId: tid as TenantId,
    isolationTier: "shared",
    dbClusterKey: "default",
    source: "token",
  }),
) {
  const context = new TenantContext();
  const resolver = {
    resolveHost,
    resolveTokenTenant,
  } as unknown as TenantResolver;
  const mw = new TenantResolutionMiddleware(resolver, context, tokens);
  return { mw, context };
}

function tenantToken(tid: string): Promise<string> {
  return tokens.signTenantAccessToken({
    sub: "00000000-0000-4000-8000-000000000101",
    acct: "00000000-0000-4000-8000-000000000a01",
    tid,
    sid: "00000000-0000-4000-8000-000000000501",
    psid: "00000000-0000-4000-8000-000000000601",
  });
}

const hostResolved = async (): Promise<HostOutcome> => ({
  status: "resolved",
  value: {
    tenantId: HOST_TENANT,
    slug: "acme",
    isolationTier: "shared",
    dbClusterKey: "default",
    source: "subdomain",
  },
});

describe("TenantResolutionMiddleware (spec 02 §4, adr/0008 — server-side sources only)", () => {
  it("establishes the host-resolved context around the rest of the pipeline", async () => {
    const { mw, context } = middleware(hostResolved);
    const next = vi.fn(() => {
      expect(context.get()?.tenantId).toBe(HOST_TENANT);
    });
    await mw.use(
      requestWith({ host: "acme.example.com" }),
      {} as Response,
      next as NextFunction,
    );
    expect(next).toHaveBeenCalledTimes(1);
    expect(next.mock.calls[0]).toEqual([]);
  });

  it("spoofed-context: a browser-supplied x-tenant-id is ignored — the host-derived tenant wins (00 §3)", async () => {
    const warn = vi
      .spyOn(Logger.prototype, "warn")
      .mockImplementation(() => {});
    const resolveHost = vi.fn(hostResolved);
    const { mw, context } = middleware(resolveHost);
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
    // Only the Host header entered resolution.
    expect(resolveHost).toHaveBeenCalledWith("acme.example.com");
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("single-origin hosted: a verified tenant-audience bearer's tid is the source", async () => {
    const { mw, context } = middleware(async () => ({ status: "none" }));
    const next = vi.fn(() => {
      expect(context.get()).toMatchObject({
        tenantId: TOKEN_TENANT,
        source: "token",
      });
    });
    await mw.use(
      requestWith({
        host: "app.example.com",
        authorization: `Bearer ${await tenantToken(TOKEN_TENANT)}`,
      }),
      {} as Response,
      next as NextFunction,
    );
    expect(next).toHaveBeenCalledTimes(1);
  });

  it("host and token disagree → 401, fail closed, no context", async () => {
    const { mw, context } = middleware(hostResolved);
    const next = vi.fn();
    await mw.use(
      requestWith({
        host: "acme.example.com",
        authorization: `Bearer ${await tenantToken(TOKEN_TENANT)}`,
      }),
      {} as Response,
      next as NextFunction,
    );
    expect(next).toHaveBeenCalledTimes(1);
    const err = next.mock.calls[0]?.[0] as HttpException;
    expect(err).toBeInstanceOf(HttpException);
    expect(err.getStatus()).toBe(401);
    expect(context.get()).toBeUndefined();
  });

  it("a platform-audience bearer is never a tenant source", async () => {
    const { mw, context } = middleware(async () => ({ status: "none" }));
    const platform = await tokens.signPlatformAccessToken({
      sub: "00000000-0000-4000-8000-000000000a01",
      psid: "00000000-0000-4000-8000-000000000601",
    });
    const next = vi.fn(() => {
      expect(context.get()).toBeUndefined();
    });
    await mw.use(
      requestWith({
        host: "app.example.com",
        authorization: `Bearer ${platform}`,
      }),
      {} as Response,
      next as NextFunction,
    );
    expect(next).toHaveBeenCalledTimes(1);
    expect(next.mock.calls[0]).toEqual([]);
  });

  it("a host source matching an inactive tenant runs WITHOUT context and flags the request (guard fails tenant routes closed)", async () => {
    const { mw, context } = middleware(async () => ({ status: "unresolved" }));
    const request = requestWith({ host: "ghost.example.com" });
    const next = vi.fn(() => {
      expect(context.get()).toBeUndefined();
    });
    await mw.use(request, {} as Response, next as NextFunction);
    expect(next).toHaveBeenCalledTimes(1);
    expect(next.mock.calls[0]).toEqual([]);
    expect(
      (request as unknown as Record<symbol, unknown>)[TENANT_RESOLUTION_FAILED],
    ).toBe(true);
  });
});
