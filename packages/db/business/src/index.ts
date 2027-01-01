export const name = "@myofficehrm/db-business" as const;

// The query-construction vocabulary is part of the driver-seam
// contract: integration specs at the api composition root (the only
// api element permitted to import this package) build fixture and
// verification SQL through this re-export instead of touching
// drizzle-orm directly — the driver ban stays absolute for them.
export { sql } from "drizzle-orm";

export * from "./schema.js";
export * from "./executor.js";
export * from "./precondition.js";
export * from "./queries.js";
export * from "./record-lock-queries.js";
export * from "./org-queries.js";
export * from "./employee-queries.js";
export * from "./employee-rowset-queries.js";
export * from "./sensitive-queries.js";
export * from "./employee-catalog-queries.js";
export * from "./scope-group-queries.js";
export * from "./document-types.js";
export * from "./document-queries.js";
export * from "./leave-queries.js";
export * from "./leave-ledger.js";
export * from "./leave-requests-queries.js";
export * from "./consistency-queries.js";
export * from "./workflow-queries.js";
export * from "./report-queries.js";
export * from "./webhook-queries.js";
export * from "./lookup-data-queries.js";
export * from "./studio-queries.js";
export * from "./job-queries.js";
export * from "./notification-queries.js";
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
export {
  deleteAccountFixtures,
  deleteBusinessRowsForTenants,
} from "./migrate/fixtures.js";

// P2-T14 / adr/0007 cond 12 — the erasure manifest (the enumerated
// contract Phase-3 tables register into) + the owner-tier erasure
// engine. The engine's `pg`-typed surface stays inside the migrate
// lane's posture: api code calls it but never imports the driver.
export {
  ERASURE_MANIFEST,
  TENANT_DELETE_TABLES,
  type ErasureManifest,
  type ErasureTableEntry,
  type ErasureSubjectRule,
  type ErasureSubjectVia,
  type ErasureSubjectRelease,
  type ErasureScope,
  type ErasureSubjectMode,
  type ErasureTenantDisposition,
} from "./erasure-manifest.js";
export {
  assertSchemaCoveredByManifest,
  connectErasure,
  eraseSubjectRows,
  eraseTenantRows,
  tombstoneTenant,
  exportSubjectRows,
  exportTenantRows,
  findTenantForErasure,
  latestMigrationName,
  resolveEraseSubject,
  resolveErasureDsn,
  type ErasureFileRef,
  type ErasureResult,
  type ErasureSubject,
  type ErasureTableRows,
  type ErasureTenant,
} from "./erasure.js";
// adr/0008 — the catalog Account-erasure operator path (tombstone) +
// principal-only anonymisation, same owner-tier posture.
export {
  AccountErasurePreconditionError,
  anonymizeTenantPrincipal,
  eraseAccountRows,
  findAccountForErasure,
  findAccountPrincipalBindings,
  type AccountPrincipalBinding,
  type ErasureAccount,
  type PrincipalErasureResult,
} from "./account-erasure.js";
