import type { TenantId } from "@myofficehrm/types";
import { describe, expect, it } from "vitest";

import {
  TenantContext,
  TenantContextUnavailableError,
} from "./tenant-context.js";

const A = "00000000-0000-4000-8000-00000000000a" as TenantId;
const B = "00000000-0000-4000-8000-00000000000b" as TenantId;

describe("TenantContext (AsyncLocalStorage — adr/0004)", () => {
  it("require() throws when no context is established", () => {
    const context = new TenantContext();
    expect(() => context.require()).toThrow(TenantContextUnavailableError);
    expect(context.get()).toBeUndefined();
  });

  it("run() exposes the context to everything inside the scope", () => {
    const context = new TenantContext();
    const seen = context.run({ tenantId: A, source: "fixed" }, () =>
      context.require(),
    );
    expect(seen.tenantId).toBe(A);
    expect(seen.source).toBe("fixed");
  });

  it("context does not leak past the run scope (stale-cache: a reused request context can never carry tenant_id into the next request)", async () => {
    const context = new TenantContext();
    await context.run({ tenantId: A, source: "subdomain" }, async () => {
      await Promise.resolve();
      expect(context.require().tenantId).toBe(A);
    });
    expect(context.get()).toBeUndefined();
    expect(() => context.require()).toThrow(TenantContextUnavailableError);
  });

  it("interleaved async scopes never cross tenant_id (stale-cache)", async () => {
    const context = new TenantContext();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const aDone = context.run(
      { tenantId: A, source: "subdomain" },
      async () => {
        await gate; // A is parked mid-request holding its context
        return context.require().tenantId;
      },
    );
    // B runs while A is still suspended — a shared store would leak here.
    const bSeen = context.run(
      { tenantId: B, source: "host-map" },
      () => context.require().tenantId,
    );

    release();
    expect(await aDone).toBe(A);
    expect(bSeen).toBe(B);
  });

  it("a nested run shadows the outer scope only inside itself", () => {
    const context = new TenantContext();
    context.run({ tenantId: A, source: "fixed" }, () => {
      const inner = context.run(
        { tenantId: B, source: "job" },
        () => context.require().tenantId,
      );
      expect(inner).toBe(B);
      expect(context.require().tenantId).toBe(A);
    });
  });

  it("the job re-establish path (adr/0007 cond 11): run() with a payload tenant_id makes require() resolve without a request", () => {
    const context = new TenantContext();
    const jobPayloadTenant = B; // carried in the job payload
    const seen = context.run(
      { tenantId: jobPayloadTenant, source: "job" },
      () => context.require(),
    );
    expect(seen.tenantId).toBe(B);
    expect(seen.source).toBe("job");
  });
});
