import type { TenantId } from "@myofficehrm/types";
import { describe, expect, it, vi } from "vitest";

import { TenantContext } from "../tenancy/tenant-context.js";
import type {
  TenantDirectory,
  TenantRecord,
} from "../tenancy/tenant-directory.js";
import { TenantDbResolver } from "./tenant-db-resolver.js";
import { TENANT_PLACEMENT_CACHE_TTL_MS } from "./tenant-placement.js";

const tenantId = "00000000-0000-4000-8000-0000000000aa" as TenantId;
const otherTenantId = "00000000-0000-4000-8000-0000000000bb" as TenantId;

function record(
  id: TenantId = tenantId,
  dbClusterKey = "default",
): TenantRecord {
  return {
    id,
    slug: "spec-tenant",
    name: "Spec Tenant",
    status: "active",
    isolationTier: "shared",
    dbClusterKey,
  };
}

function directoryReturning(
  rows: Array<TenantRecord | undefined>,
): TenantDirectory & { findTenantById: ReturnType<typeof vi.fn> } {
  const findTenantById = vi.fn(async () => rows.shift());
  return {
    findTenantById,
    findTenantBySlug: vi.fn(async () => undefined),
    listActiveTenants: vi.fn(async () => []),
  };
}

describe("TenantDbResolver — adr/0010 context-first placement lookup", () => {
  it("uses ambient placement for the same tenant and never consults the directory", async () => {
    const directory = directoryReturning([record()]);
    const context = new TenantContext();
    const resolver = new TenantDbResolver(context, directory);
    const placement = await context.run(
      {
        tenantId,
        isolationTier: "shared",
        dbClusterKey: "default",
        source: "token",
      },
      () => resolver.resolve(tenantId),
    );

    expect(placement).toEqual({
      isolationTier: "shared",
      dbClusterKey: "default",
    });
    expect(directory.findTenantById).not.toHaveBeenCalled();
  });

  it("ignores ambient placement for a different tenant and uses the directory fallback", async () => {
    const context = new TenantContext();
    const directory = directoryReturning([record(tenantId)]);
    const resolver = new TenantDbResolver(context, directory);

    const placement = await context.run(
      { tenantId: otherTenantId, dbClusterKey: "default", source: "job" },
      () => resolver.resolve(tenantId),
    );

    expect(placement.dbClusterKey).toBe("default");
    expect(directory.findTenantById).toHaveBeenCalledWith(tenantId);
  });

  it("lets a sparse job-style context fall back to TENANT_DIRECTORY", async () => {
    const context = new TenantContext();
    const directory = directoryReturning([record(tenantId)]);
    const resolver = new TenantDbResolver(context, directory);

    const placement = await context.run({ tenantId, source: "job" }, () =>
      resolver.resolve(tenantId),
    );

    expect(placement).toEqual({
      isolationTier: "shared",
      dbClusterKey: "default",
    });
    expect(directory.findTenantById).toHaveBeenCalledTimes(1);
  });

  it("caches positive placement inside the short TTL and reads again after expiry", async () => {
    let now = 1_000;
    const directory = directoryReturning([record(tenantId), record(tenantId)]);
    const resolver = new TenantDbResolver(
      new TenantContext(),
      directory,
      () => now,
    );

    await resolver.resolve(tenantId);
    now += TENANT_PLACEMENT_CACHE_TTL_MS - 1;
    await resolver.resolve(tenantId);
    expect(directory.findTenantById).toHaveBeenCalledTimes(1);

    now += 2;
    await resolver.resolve(tenantId);
    expect(directory.findTenantById).toHaveBeenCalledTimes(2);
  });

  it("does not negative-cache a missing tenant", async () => {
    const directory = directoryReturning([undefined, record(tenantId)]);
    const resolver = new TenantDbResolver(new TenantContext(), directory);

    await expect(resolver.resolve(tenantId)).rejects.toMatchObject({
      reason: "placement-missing",
    });
    await expect(resolver.resolve(tenantId)).resolves.toMatchObject({
      dbClusterKey: "default",
    });
    expect(directory.findTenantById).toHaveBeenCalledTimes(2);
  });

  it("fails closed when sparse context has no directory binding", async () => {
    const resolver = new TenantDbResolver(new TenantContext(), undefined);
    await expect(resolver.resolve(tenantId)).rejects.toMatchObject({
      reason: "placement-unreadable",
    });
  });

  it("fails closed when the directory lookup itself is unreadable", async () => {
    const directory: TenantDirectory = {
      findTenantById: vi.fn(async () => {
        throw new Error("catalog unavailable");
      }),
      findTenantBySlug: vi.fn(async () => undefined),
      listActiveTenants: vi.fn(async () => []),
    };
    const resolver = new TenantDbResolver(new TenantContext(), directory);

    await expect(resolver.resolve(tenantId)).rejects.toMatchObject({
      reason: "placement-unreadable",
    });
  });

  it("fails closed on malformed placement rather than treating it as default", async () => {
    const context = new TenantContext();
    const resolver = new TenantDbResolver(context, undefined);

    await expect(
      context.run({ tenantId, dbClusterKey: "", source: "job" }, () =>
        resolver.resolve(tenantId),
      ),
    ).rejects.toMatchObject({ reason: "placement-unreadable" });
  });
});
