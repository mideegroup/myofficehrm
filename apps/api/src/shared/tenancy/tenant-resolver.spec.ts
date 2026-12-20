import type { ConfigService } from "@nestjs/config";
import { HttpException, HttpStatus } from "@nestjs/common";
import { describe, expect, it, vi } from "vitest";

import type { TenantId } from "@myofficehrm/types";

import type { Env } from "../config/env.schema.js";
import type { TenantDirectory, TenantRecord } from "./tenant-directory.js";
import {
  TENANT_UNRESOLVED_CODE,
  TenantResolver,
  TenantUnresolvedError,
} from "./tenant-resolver.js";

const TENANT_A: TenantRecord = {
  id: "00000000-0000-4000-8000-00000000000a" as TenantId,
  slug: "acme",
  name: "Acme Corp",
  status: "active",
  isolationTier: "shared",
  dbClusterKey: "default",
};
const TENANT_B: TenantRecord = {
  id: "00000000-0000-4000-8000-00000000000b" as TenantId,
  slug: "beta",
  name: "Beta LLC",
  status: "active",
  isolationTier: "shared",
  dbClusterKey: "default",
};
const FIXED_ID = "00000000-0000-4000-8000-00000000000f";

function fakeConfig(env: Partial<Env>): ConfigService<Env, true> {
  return {
    get: (key: string) => env[key as keyof Env],
  } as unknown as ConfigService<Env, true>;
}

function fakeDirectory(overrides: Partial<TenantDirectory> = {}) {
  return {
    findTenantById: vi.fn<TenantDirectory["findTenantById"]>(
      async () => undefined,
    ),
    findTenantBySlug: vi.fn<TenantDirectory["findTenantBySlug"]>(
      async () => undefined,
    ),
    ...overrides,
  } as TenantDirectory & {
    findTenantById: ReturnType<typeof vi.fn>;
    findTenantBySlug: ReturnType<typeof vi.fn>;
  };
}

function resolver(
  env: Partial<Env>,
  directory: TenantDirectory,
): TenantResolver {
  return new TenantResolver(fakeConfig(env), directory);
}

describe("TenantResolver — source precedence (spec 02 §4, adr/0004)", () => {
  it("TENANT_FIXED_ID wins over every host-derived source (self-hosted tier)", async () => {
    const directory = fakeDirectory({
      findTenantById: vi.fn(async () => TENANT_A),
      findTenantBySlug: vi.fn(async () => TENANT_B),
    });
    const r = resolver(
      {
        TENANT_FIXED_ID: FIXED_ID,
        TENANT_HOST_MAP: '{"acme.example.com":"beta"}',
        TENANT_BASE_DOMAIN: "example.com",
      },
      directory,
    );

    const ctx = await r.resolve("acme.example.com");
    expect(ctx).toEqual({
      tenantId: TENANT_A.id,
      slug: "acme",
      name: "Acme Corp",
      isolationTier: "shared",
      dbClusterKey: "default",
      source: "fixed",
    });
    expect(directory.findTenantById).toHaveBeenCalledWith(FIXED_ID);
    expect(directory.findTenantBySlug).not.toHaveBeenCalled();
  });

  it("fixed tenant re-reads + re-verifies the catalog row per request — a suspended tenant stops resolving (spec 14 §2, 07 §3)", async () => {
    const directory = fakeDirectory({
      findTenantById: vi
        .fn()
        .mockResolvedValueOnce(TENANT_A)
        .mockResolvedValue({ ...TENANT_A, status: "suspended" }),
    });
    const r = resolver({ TENANT_FIXED_ID: FIXED_ID }, directory);

    const ctx = await r.resolve("one.example.com");
    expect(ctx.tenantId).toBe(TENANT_A.id);
    // The status flip lands between requests — the next resolve must
    // re-check the row, not replay a memoized context.
    await expect(r.resolve("two.example.com")).rejects.toBeInstanceOf(
      TenantUnresolvedError,
    );
    expect(directory.findTenantById).toHaveBeenCalledTimes(2);
  });

  it("TENANT_HOST_MAP maps a configured host to its slug", async () => {
    const directory = fakeDirectory({
      findTenantBySlug: vi.fn(async () => TENANT_B),
    });
    const r = resolver(
      { TENANT_HOST_MAP: '{"hrm.example.com":"beta"}' },
      directory,
    );

    const ctx = await r.resolve("hrm.example.com:443");
    expect(ctx).toEqual({
      tenantId: TENANT_B.id,
      slug: "beta",
      name: "Beta LLC",
      isolationTier: "shared",
      dbClusterKey: "default",
      source: "host-map",
    });
    expect(directory.findTenantBySlug).toHaveBeenCalledWith("beta");
  });

  it("TENANT_BASE_DOMAIN resolves <slug>.<base> subdomains (F13)", async () => {
    const directory = fakeDirectory({
      findTenantBySlug: vi.fn(async () => TENANT_A),
    });
    const r = resolver(
      { TENANT_BASE_DOMAIN: "myofficehrm.example" },
      directory,
    );

    const ctx = await r.resolve("ACME.myofficehrm.example:8443");
    expect(ctx).toEqual({
      tenantId: TENANT_A.id,
      slug: "acme",
      name: "Acme Corp",
      isolationTier: "shared",
      dbClusterKey: "default",
      source: "subdomain",
    });
    expect(directory.findTenantBySlug).toHaveBeenCalledWith("acme");
  });

  it("host-map hits take precedence over subdomain parsing", async () => {
    const directory = fakeDirectory({
      findTenantBySlug: vi.fn(async () => TENANT_B),
    });
    const r = resolver(
      {
        TENANT_HOST_MAP: '{"acme.myofficehrm.example":"beta"}',
        TENANT_BASE_DOMAIN: "myofficehrm.example",
      },
      directory,
    );

    const ctx = await r.resolve("acme.myofficehrm.example");
    expect(ctx.source).toBe("host-map");
    expect(directory.findTenantBySlug).toHaveBeenCalledWith("beta");
  });
});

describe("TenantResolver — fail closed (canon envelope, spec 13 §5)", () => {
  it.each([
    ["no sources configured", {}, "acme.example.com"],
    ["unmapped host", { TENANT_BASE_DOMAIN: "example.com" }, "elsewhere.io"],
    [
      "base host itself (no slug label)",
      { TENANT_BASE_DOMAIN: "example.com" },
      "example.com",
    ],
    [
      "multi-label subdomain",
      { TENANT_BASE_DOMAIN: "example.com" },
      "a.b.example.com",
    ],
    ["missing Host header", { TENANT_BASE_DOMAIN: "example.com" }, undefined],
  ])("throws TENANT_UNRESOLVED (%s)", async (_case, env, host) => {
    const directory = fakeDirectory();
    await expect(resolver(env, directory).resolve(host)).rejects.toBeInstanceOf(
      HttpException,
    );
    try {
      await resolver(env, directory).resolve(host);
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(TenantUnresolvedError);
      const http = e as HttpException;
      expect(http.getStatus()).toBe(HttpStatus.NOT_FOUND);
      expect(http.getResponse()).toMatchObject({
        code: TENANT_UNRESOLVED_CODE,
      });
    }
  });

  it.each(["provisioning", "suspended", "deleting"])(
    "a non-active tenant fails closed (status=%s)",
    async (status) => {
      const directory = fakeDirectory({
        findTenantBySlug: vi.fn(async () => ({ ...TENANT_A, status })),
      });
      await expect(
        resolver({ TENANT_BASE_DOMAIN: "example.com" }, directory).resolve(
          "acme.example.com",
        ),
      ).rejects.toBeInstanceOf(TenantUnresolvedError);
    },
  );

  it("a resolved slug whose tenant row is gone fails closed", async () => {
    const directory = fakeDirectory({
      findTenantBySlug: vi.fn(async () => undefined),
    });
    await expect(
      resolver({ TENANT_BASE_DOMAIN: "example.com" }, directory).resolve(
        "ghost.example.com",
      ),
    ).rejects.toBeInstanceOf(TenantUnresolvedError);
  });
});

describe("TenantResolver — construction validation", () => {
  it("malformed TENANT_HOST_MAP JSON fails fast at construction", () => {
    expect(() =>
      resolver({ TENANT_HOST_MAP: "not-json{" }, fakeDirectory()),
    ).toThrow();
  });

  it("a host map entry whose value is not a slug fails fast", () => {
    expect(() =>
      resolver(
        { TENANT_HOST_MAP: '{"hrm.example.com":"Bad Slug!"}' },
        fakeDirectory(),
      ),
    ).toThrow(/TENANT_HOST_MAP/);
  });
});

describe("TenantResolver — adr/0008 token source + non-throwing host outcome", () => {
  it("resolveHost reports `none` when no host source is configured (single-origin hosted)", async () => {
    const r = resolver({}, fakeDirectory());
    await expect(r.resolveHost("app.example.com")).resolves.toEqual({
      status: "none",
    });
  });

  it("resolveHost reports `unresolved` for a matched-but-inactive tenant (tenant routes fail closed)", async () => {
    const directory = fakeDirectory({
      findTenantBySlug: vi.fn(async () => ({
        ...TENANT_A,
        status: "suspended",
      })),
    });
    const r = resolver({ TENANT_BASE_DOMAIN: "example.com" }, directory);
    await expect(r.resolveHost("acme.example.com")).resolves.toEqual({
      status: "unresolved",
    });
  });

  it("a verified token tid resolves an ACTIVE tenant with source `token`", async () => {
    const directory = fakeDirectory({
      findTenantById: vi.fn(async () => TENANT_B),
    });
    const ctx = await resolver({}, directory).resolveTokenTenant(TENANT_B.id);
    expect(ctx).toMatchObject({
      tenantId: TENANT_B.id,
      isolationTier: "shared",
      dbClusterKey: "default",
      source: "token",
    });
  });

  it("a token tid naming a suspended or missing tenant yields no context", async () => {
    const suspended = fakeDirectory({
      findTenantById: vi.fn(async () => ({ ...TENANT_B, status: "suspended" })),
    });
    await expect(
      resolver({}, suspended).resolveTokenTenant(TENANT_B.id),
    ).resolves.toBeUndefined();
    await expect(
      resolver({}, fakeDirectory()).resolveTokenTenant(TENANT_B.id),
    ).resolves.toBeUndefined();
  });
});
