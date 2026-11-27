export const name = "@myofficehrm/db-business" as const;
export * from "./schema.js";
export * from "./executor.js";
export * from "./queries.js";
export * from "./org-queries.js";
export * from "./employee-queries.js";
export * from "./employee-rowset-queries.js";
export * from "./sensitive-queries.js";
export * from "./employee-catalog-queries.js";
export * from "./scope-group-queries.js";
export * from "./document-types.js";
export * from "./document-queries.js";
export * from "./job-queries.js";
export * from "./seed.js";

// P2-T9 §11 consistency-check consumer — the migrate lane's posture
// inspector + pure diff are legal api-side (world-readable catalogs
// under app_runtime, plus the reviewed baseline). `drift`/`assertDrift`
// stay CLI-only: they hold the migration-role connection strings.
export {
  inspectPosture,
  type Posture,
  type PostureQueryable,
} from "./migrate/posture.js";
export {
  diffPosture,
  type DriftItem,
  type DriftKind,
  type DriftReport,
} from "./migrate/drift.js";
export { loadCoverageConfig, type CoverageConfig } from "./migrate/coverage.js";
