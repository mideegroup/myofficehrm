import { describe, expect, it } from "vitest";

import {
  PLATFORM_SCOPE_KEY,
  PUBLIC_ROUTE_KEY,
} from "../../shared/auth/decorators.js";
import { parseSetupBody, provisionBody } from "./provisioning.dto.js";
import {
  decideSetupAccess,
  ProvisioningKillSignal,
  type ProvisionStepTrace,
} from "./provisioning.service.js";
import { SetupController } from "./setup.controller.js";
import { SetupRateLimitService } from "./setup-rate-limit.service.js";
import { NoopWelcomeMailer } from "./welcome.js";

/**
 * Unit coverage for the non-DB surface (08 §4 — the always-on half of
 * the card): the setup-wizard gate decision table, the request contract,
 * the kill-signal seam, and the canon-ordered step trace. The DB-gated
 * orchestration suite lives in provisioning.integration.spec.ts.
 */

describe("SetupController route scope", () => {
  it("is public platform scope so first-run setup needs no tenant", () => {
    expect(Reflect.getMetadata(PLATFORM_SCOPE_KEY, SetupController)).toBe(true);
    for (const handler of [
      SetupController.prototype.status,
      SetupController.prototype.provision,
    ]) {
      expect(Reflect.getMetadata(PUBLIC_ROUTE_KEY, handler)).toBe(true);
    }
  });
});

describe("decideSetupAccess — the first-run/operator gate", () => {
  const base = {
    setupTokenConfigured: false,
    presentedTokenValid: false,
    fixedTenantConfigured: false,
    otherTenantExists: false,
  };

  it("no token + no other tenant → allow (the first-run window)", () => {
    expect(decideSetupAccess(base)).toBe("allow");
  });

  it("no token + another tenant exists → closed (the window shut at tenant birth, not activation)", () => {
    expect(decideSetupAccess({ ...base, otherTenantExists: true })).toBe(
      "closed",
    );
  });

  it("token configured + not presented → forbidden, even pre-first-run", () => {
    expect(decideSetupAccess({ ...base, setupTokenConfigured: true })).toBe(
      "forbidden",
    );
  });

  it("token configured + valid + no other tenant → allow (operator path)", () => {
    expect(
      decideSetupAccess({
        ...base,
        setupTokenConfigured: true,
        presentedTokenValid: true,
      }),
    ).toBe("allow");
  });

  it("token configured + valid + another tenant + non-fixed → allow (operator can provision N+1)", () => {
    expect(
      decideSetupAccess({
        ...base,
        setupTokenConfigured: true,
        presentedTokenValid: true,
        otherTenantExists: true,
      }),
    ).toBe("allow");
  });

  it("token configured + valid + another tenant + fixed → closed (single-tenant pin)", () => {
    expect(
      decideSetupAccess({
        ...base,
        setupTokenConfigured: true,
        presentedTokenValid: true,
        fixedTenantConfigured: true,
        otherTenantExists: true,
      }),
    ).toBe("closed");
  });
});

describe("provisionBody — the setup-wizard contract", () => {
  const valid = {
    slug: "acme-ltd",
    name: "Acme Ltd",
    adminEmail: "admin@acme.test",
    adminDisplayName: "Acme Admin",
  };

  it("accepts the documented shape", () => {
    expect(provisionBody.safeParse(valid).success).toBe(true);
  });

  it("rejects non-dns-safe slugs (the resolver's slug alphabet)", () => {
    for (const slug of ["ACME", "a_cme", "-acme", "acme!", "a".repeat(64)]) {
      expect(
        provisionBody.safeParse({ ...valid, slug }).success,
        `slug ${slug}`,
      ).toBe(false);
    }
  });

  it("rejects missing admin fields — the invite model needs an addressee", () => {
    const noEmail: Partial<typeof valid> = { ...valid };
    delete noEmail.adminEmail;
    const noName: Partial<typeof valid> = { ...valid };
    delete noName.adminDisplayName;
    expect(provisionBody.safeParse(noEmail).success).toBe(false);
    expect(provisionBody.safeParse(noName).success).toBe(false);
  });

  it("parseSetupBody maps issues to the canon VALIDATION_FAILED envelope", () => {
    const err = (() => {
      try {
        parseSetupBody(provisionBody, {});
        return undefined;
      } catch (e) {
        return e;
      }
    })() as { getResponse?: () => unknown; getStatus?: () => number };
    expect(err.getStatus?.()).toBe(422);
    const body = err.getResponse?.() as { code?: string; details?: unknown };
    expect(body.code).toBe("VALIDATION_FAILED");
    expect(Array.isArray(body.details)).toBe(true);
  });
});

describe("ProvisioningKillSignal — the kill-at verification seam", () => {
  it("names the step the run died at", () => {
    const signal = new ProvisioningKillSignal("seed");
    expect(signal.step).toBe("seed");
    expect(signal.message).toContain("seed");
    expect(signal).toBeInstanceOf(Error);
  });
});

describe("NoopWelcomeMailer — the default delivery seam", () => {
  it("suppresses the notice without touching a transport", async () => {
    await expect(
      new NoopWelcomeMailer().sendWelcome({
        tenantId: "t-1",
        tenantSlug: "acme",
        to: "admin@acme.test",
        displayName: "Acme Admin",
      }),
    ).resolves.toBeUndefined();
  });
});

describe("SetupRateLimitService — the unauthed surface's limiter", () => {
  it("allows up to MAX_HITS per window then reports retry-after", () => {
    const limiter = new SetupRateLimitService();
    const now = 1_000_000;
    for (let i = 0; i < 10; i += 1) {
      expect(limiter.hit("provision|1.2.3.4", now)).toBeUndefined();
    }
    expect(limiter.hit("provision|1.2.3.4", now)).toBeGreaterThan(0);
    // A different key has its own window.
    expect(limiter.hit("provision|5.6.7.8", now)).toBeUndefined();
    expect(limiter.hit("status|1.2.3.4", now)).toBeUndefined();
  });

  it("a new window resets the count", () => {
    const limiter = new SetupRateLimitService();
    const t0 = 1_000_000;
    for (let i = 0; i < 10; i += 1) {
      limiter.hit("provision|1.2.3.4", t0);
    }
    expect(limiter.hit("provision|1.2.3.4", t0 + 61_000)).toBeUndefined();
  });

  it("reset() clears every bucket — the test seam", () => {
    const limiter = new SetupRateLimitService();
    for (let i = 0; i < 10; i += 1) {
      limiter.hit("provision|1.2.3.4");
    }
    limiter.reset();
    expect(limiter.hit("provision|1.2.3.4")).toBeUndefined();
  });
});

// Type-level smoke: the trace shape the response + evidence carry.
const _traceShape: ProvisionStepTrace = {
  step: "activate",
  status: "done",
  attempts: 1,
  error: null,
};
void _traceShape;
