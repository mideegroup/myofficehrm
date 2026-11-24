/**
 * The entitlement snapshot shape (P1-T6, adr/0005, spec 02 §6 / 03 §8 /
 * 14 §4) — what the resolver caches in `business.tenant_settings` under
 * `entitlement.snapshot` so request-time feature checks never touch
 * catalog. This module is pure mapping/evaluation — no I/O — so the
 * validity/grace semantics are unit-testable without a database.
 *
 * Feature-key vocabulary (adr/0005): `module:<name>` gates premium
 * package registration (12 §3 candidate modules); `cap:<name>` gates
 * capabilities (push relay, mobile-app license, usage ceilings). The
 * catalog `entitlements.features` jsonb and the license token's
 * `features` claim both carry these keys already resolved — the
 * resolver copies them verbatim into the snapshot; plan→feature
 * derivation is an upstream ops/vendor concern (the catalog row is the
 * *resolved* record), never request-path work.
 */

/** D4: 30-day grace — feature checks stay on through graceDeadline. */
export const ENTITLEMENT_GRACE_DAYS = 30;

/** TenantSetting keys the entitlement surface owns. */
export const ENTITLEMENT_SNAPSHOT_KEY = "entitlement.snapshot";
export const ENTITLEMENT_LICENSE_KEY = "entitlement.license";

export interface EntitlementSnapshot {
  /** Shape version — consumers must tolerate unknown newer versions. */
  schemaVersion: 1;
  /** Which source produced this snapshot (topologies per adr/0005). */
  source: "catalog" | "license" | "community";
  planCode: string;
  /** Resolved feature flags — `module:<name>` / `cap:<name>` → enabled. */
  features: Record<string, boolean>;
  /** ISO instant the entitlement stops being valid; null = perpetual. */
  validUntil: string | null;
  /** ISO instant grace ends (validUntil + 30d); null when perpetual. */
  graceDeadline: string | null;
  /** ISO instant this snapshot was resolved — the staleness bound. */
  fetchedAt: string;
  /**
   * Source-side version marker — the catalog row's `updated_at` ISO, or
   * the license token's `jti`. Lets ops/audit compare snapshot vs source
   * without re-reading the source on the request path.
   */
  sourceVersion: string;
}

export type EntitlementStatus = "active" | "grace" | "expired" | "none";

function addDays(iso: string, days: number): string {
  return new Date(
    new Date(iso).getTime() + days * 24 * 60 * 60 * 1000,
  ).toISOString();
}

function parseIso(value: unknown): string | null {
  if (typeof value !== "string" || value === "") return null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

/** The no-entitlement baseline — community/free: nothing gated on. */
export function baselineSnapshot(
  source: EntitlementSnapshot["source"],
  planCode: string,
  now: Date,
): EntitlementSnapshot {
  return {
    schemaVersion: 1,
    source,
    planCode,
    features: {},
    validUntil: null,
    graceDeadline: null,
    fetchedAt: now.toISOString(),
    sourceVersion: "none",
  };
}

/**
 * SaaS mapping — the catalog `Entitlement` row verbatim (its `features`
 * jsonb is already the resolved flag set per spec 03 §2). A missing row
 * resolves to the free baseline under the same source.
 */
export function snapshotFromCatalog(
  row:
    | {
        planCode: string;
        features: unknown;
        validUntil: Date | null;
        updatedAt: Date;
      }
    | undefined,
  now: Date,
): EntitlementSnapshot {
  if (row === undefined) return baselineSnapshot("catalog", "free", now);
  const validUntil =
    row.validUntil === null ? null : row.validUntil.toISOString();
  return {
    schemaVersion: 1,
    source: "catalog",
    planCode: row.planCode,
    features: readFeatures(row.features),
    validUntil,
    graceDeadline:
      validUntil === null ? null : addDays(validUntil, ENTITLEMENT_GRACE_DAYS),
    fetchedAt: now.toISOString(),
    sourceVersion: row.updatedAt.toISOString(),
  };
}

/**
 * Self-hosted mapping — verified license-token claims → snapshot
 * (adr/0005). `validUntil`/`validFrom` are DATA claims (not JWT `exp`):
 * validity is evaluated under D4 grace semantics at check time.
 */
export function snapshotFromLicense(
  claims: {
    jti: string;
    plan: string;
    features: Record<string, boolean>;
    validUntil: string | null;
  },
  now: Date,
): EntitlementSnapshot {
  const validUntil = parseIso(claims.validUntil);
  return {
    schemaVersion: 1,
    source: "license",
    planCode: claims.plan,
    features: claims.features,
    validUntil,
    graceDeadline:
      validUntil === null ? null : addDays(validUntil, ENTITLEMENT_GRACE_DAYS),
    fetchedAt: now.toISOString(),
    sourceVersion: claims.jti,
  };
}

/**
 * Lifecycle state at `now`:
 *  - `none`    — no snapshot cached (pre-entitlement tenant).
 *  - `active`  — perpetual or within `validUntil`.
 *  - `grace`   — past `validUntil`, inside the 30-day grace window.
 *  - `expired` — past `graceDeadline` (gated features go false).
 */
export function snapshotStatus(
  snapshot: EntitlementSnapshot | undefined,
  now: Date,
): EntitlementStatus {
  if (snapshot === undefined) return "none";
  if (snapshot.graceDeadline === null) return "active";
  if (now.toISOString() <= snapshot.graceDeadline) {
    return snapshot.validUntil !== null &&
      now.toISOString() > snapshot.validUntil
      ? "grace"
      : "active";
  }
  return "expired";
}

/**
 * The request-time check (D4 "never hard-fail"): always a boolean,
 * never a throw — absent snapshot or unknown key → false (fail-closed
 * for gating: an unlisted feature is not entitled). Features stay on
 * through `graceDeadline`; past it, gated features go false while the
 * platform keeps serving — soft deny, never a lockout.
 */
export function isFeatureEnabled(
  snapshot: EntitlementSnapshot | undefined,
  key: string,
  now: Date,
): boolean {
  if (snapshot === undefined) return false;
  if (snapshot.features[key] !== true) return false;
  return (
    snapshot.graceDeadline === null ||
    now.toISOString() <= snapshot.graceDeadline
  );
}

/** Reads a resolved features map defensively (jsonb is `unknown`). */
export function readFeatures(value: unknown): Record<string, boolean> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return {};
  }
  const out: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(value)) {
    if (typeof v === "boolean") out[k] = v;
  }
  return out;
}

/** Defensive parse of a stored snapshot value (jsonb is `unknown`). */
export function readSnapshotValue(
  value: unknown,
): EntitlementSnapshot | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return undefined;
  }
  const v = value as Record<string, unknown>;
  if (
    v["schemaVersion"] !== 1 ||
    typeof v["planCode"] !== "string" ||
    typeof v["fetchedAt"] !== "string" ||
    typeof v["sourceVersion"] !== "string"
  ) {
    return undefined;
  }
  const source = v["source"];
  if (source !== "catalog" && source !== "license" && source !== "community") {
    return undefined;
  }
  return {
    schemaVersion: 1,
    source,
    planCode: v["planCode"],
    features: readFeatures(v["features"]),
    validUntil: parseIso(v["validUntil"]),
    graceDeadline: parseIso(v["graceDeadline"]),
    fetchedAt: v["fetchedAt"],
    sourceVersion: v["sourceVersion"],
  };
}
