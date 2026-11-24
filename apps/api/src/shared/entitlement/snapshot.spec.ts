import { describe, expect, it } from "vitest";

import {
  baselineSnapshot,
  ENTITLEMENT_GRACE_DAYS,
  isFeatureEnabled,
  readSnapshotValue,
  snapshotFromCatalog,
  snapshotFromLicense,
  snapshotStatus,
} from "./snapshot.js";

/**
 * Pure-logic coverage for the snapshot shape + D4 grace semantics
 * (P1-T6, adr/0005) — no database: the validity window arithmetic is
 * the part correctness depends on, so it lives here where every
 * boundary is one `new Date()` away.
 */

const NOW = new Date("2026-11-25T00:00:00.000Z");
const VALID_UNTIL = new Date("2026-12-31T00:00:00.000Z");

function catalogRow(
  overrides: Partial<{
    planCode: string;
    features: unknown;
    validUntil: Date | null;
    updatedAt: Date;
  }> = {},
) {
  return {
    planCode: "pro",
    features: { "module:payroll-lk": true, "cap:push-relay": true },
    validUntil: VALID_UNTIL,
    updatedAt: NOW,
    ...overrides,
  };
}

describe("snapshotFromCatalog — the SaaS mapping", () => {
  it("copies the resolved feature map verbatim; graceDeadline = validUntil + 30d", () => {
    const s = snapshotFromCatalog(catalogRow(), NOW);
    expect(s.source).toBe("catalog");
    expect(s.planCode).toBe("pro");
    expect(s.features).toEqual({
      "module:payroll-lk": true,
      "cap:push-relay": true,
    });
    expect(s.validUntil).toBe(VALID_UNTIL.toISOString());
    expect(s.graceDeadline).toBe(
      new Date(
        VALID_UNTIL.getTime() + ENTITLEMENT_GRACE_DAYS * 86_400_000,
      ).toISOString(),
    );
    expect(s.sourceVersion).toBe(NOW.toISOString());
  });

  it("a missing entitlement row resolves to the free baseline", () => {
    const s = snapshotFromCatalog(undefined, NOW);
    expect(s.source).toBe("catalog");
    expect(s.planCode).toBe("free");
    expect(s.features).toEqual({});
    expect(s.validUntil).toBeNull();
    expect(s.graceDeadline).toBeNull();
  });

  it("perpetual entitlement (validUntil null) stays perpetual — no grace bound", () => {
    const s = snapshotFromCatalog(catalogRow({ validUntil: null }), NOW);
    expect(s.validUntil).toBeNull();
    expect(s.graceDeadline).toBeNull();
  });

  it("non-boolean feature values are dropped defensively", () => {
    const s = snapshotFromCatalog(
      catalogRow({ features: { "module:x": true, junk: "yes", n: 3 } }),
      NOW,
    );
    expect(s.features).toEqual({ "module:x": true });
  });
});

describe("snapshotFromLicense — the self-hosted mapping", () => {
  const claims = {
    jti: "lic_01",
    plan: "enterprise",
    features: { "module:payroll-lk": true },
    validUntil: VALID_UNTIL.toISOString(),
  };

  it("maps verified claims; jti becomes sourceVersion", () => {
    const s = snapshotFromLicense(claims, NOW);
    expect(s.source).toBe("license");
    expect(s.planCode).toBe("enterprise");
    expect(s.sourceVersion).toBe("lic_01");
    expect(s.graceDeadline).toBe(
      new Date(
        VALID_UNTIL.getTime() + ENTITLEMENT_GRACE_DAYS * 86_400_000,
      ).toISOString(),
    );
  });

  it("null validUntil → perpetual (graceDeadline null)", () => {
    const s = snapshotFromLicense({ ...claims, validUntil: null }, NOW);
    expect(s.graceDeadline).toBeNull();
  });
});

describe("snapshotStatus — the lifecycle window", () => {
  const s = snapshotFromCatalog(catalogRow(), NOW);

  it("undefined snapshot → 'none'", () => {
    expect(snapshotStatus(undefined, NOW)).toBe("none");
  });

  it("within validUntil → 'active'; past it inside 30d → 'grace'", () => {
    expect(snapshotStatus(s, new Date("2026-12-15T00:00:00Z"))).toBe("active");
    expect(snapshotStatus(s, new Date("2027-01-10T00:00:00Z"))).toBe("grace");
  });

  it("past graceDeadline → 'expired'", () => {
    expect(snapshotStatus(s, new Date("2027-02-15T00:00:00Z"))).toBe("expired");
  });

  it("perpetual snapshot is always 'active'", () => {
    const perpetual = snapshotFromCatalog(
      catalogRow({ validUntil: null }),
      NOW,
    );
    expect(snapshotStatus(perpetual, new Date("2037-01-01T00:00:00Z"))).toBe(
      "active",
    );
  });
});

describe("isFeatureEnabled — the request-time check (D4 never hard-fail)", () => {
  const s = snapshotFromCatalog(catalogRow(), NOW);

  it("no snapshot → false; unknown key → false (fail-closed for gating)", () => {
    expect(isFeatureEnabled(undefined, "module:payroll-lk", NOW)).toBe(false);
    expect(isFeatureEnabled(s, "module:nonexistent", NOW)).toBe(false);
  });

  it("listed feature stays on through validUntil AND the grace window", () => {
    expect(
      isFeatureEnabled(
        s,
        "module:payroll-lk",
        new Date("2026-12-15T00:00:00Z"),
      ),
    ).toBe(true);
    expect(
      isFeatureEnabled(
        s,
        "module:payroll-lk",
        new Date("2027-01-15T00:00:00Z"),
      ),
    ).toBe(true); // inside grace
  });

  it("past graceDeadline the gated feature answers false — soft deny, never a lockout", () => {
    expect(
      isFeatureEnabled(
        s,
        "module:payroll-lk",
        new Date("2027-02-15T00:00:00Z"),
      ),
    ).toBe(false);
  });

  it("perpetual features never expire", () => {
    const perpetual = snapshotFromCatalog(
      catalogRow({ validUntil: null }),
      NOW,
    );
    expect(
      isFeatureEnabled(
        perpetual,
        "cap:push-relay",
        new Date("2037-01-01T00:00:00Z"),
      ),
    ).toBe(true);
  });
});

describe("readSnapshotValue — the stored-jsonb boundary", () => {
  it("round-trips a written snapshot", () => {
    const s = snapshotFromCatalog(catalogRow(), NOW);
    expect(readSnapshotValue(JSON.parse(JSON.stringify(s)))).toEqual(s);
  });

  it("rejects malformed values — wrong version, missing fields, non-objects", () => {
    expect(readSnapshotValue(undefined)).toBeUndefined();
    expect(readSnapshotValue("string")).toBeUndefined();
    expect(
      readSnapshotValue({ schemaVersion: 2, planCode: "pro" }),
    ).toBeUndefined();
    expect(
      readSnapshotValue({
        schemaVersion: 1,
        source: "bogus",
        planCode: "pro",
        fetchedAt: NOW.toISOString(),
        sourceVersion: "x",
      }),
    ).toBeUndefined();
  });
});

describe("baselineSnapshot — the community floor", () => {
  it("is perpetual, featureless, and stamped", () => {
    const s = baselineSnapshot("community", "community", NOW);
    expect(s.features).toEqual({});
    expect(s.graceDeadline).toBeNull();
    expect(s.fetchedAt).toBe(NOW.toISOString());
  });
});
