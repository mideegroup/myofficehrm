import type { QualificationTypeRow, SkillRow } from "@myofficehrm/db-business";

import type { BusinessTx } from "../db/tenant-executor.js";

import { normalizeCatalogName } from "./catalog-match.js";
import type { CatalogRepository } from "./catalog.repository.js";

/**
 * Reuse-on-write for the §6 tenant catalogs (P2-T8 retrofit) — the
 * parameterized write-path helper both catalogs ride (the visibility-ops
 * precedent: one helper, concrete tables). Every call runs inside the
 * caller's transaction.
 *
 *   normalize input → exact `name_normalized` match on a LIVE row →
 *   attach it (zero new rows) → exact match on an ARCHIVED-WITH-MERGE
 *   row → follow `merged_*_id` ONE hop to the live target and attach
 *   → otherwise insert `is_default=false` (`created_by` = caller).
 *
 * Archived-without-merge rows do NOT redirect — a re-typed name
 * creates a fresh live row (the live-only partial unique permits it;
 * that IS the archive-releases-namespace semantic). Concurrency is
 * safe on both ends: the resolved row is re-validated under FOR UPDATE
 * (the lock merge/archive hold — see below), and the insert is
 * `ON CONFLICT … DO NOTHING` on the live partial unique, so a
 * same-name race returns the same row.
 */

export interface CatalogOps<
  Row extends { id: string; name: string; deletedAt: Date | null },
> {
  findLiveByNormalized: (
    tx: BusinessTx,
    nameNormalized: string,
  ) => Promise<Row | undefined>;
  findArchivedMergedByNormalized: (
    tx: BusinessTx,
    nameNormalized: string,
  ) => Promise<Row | undefined>;
  findById: (
    tx: BusinessTx,
    id: string,
    forUpdate?: boolean,
  ) => Promise<Row | undefined>;
  insert: (
    tx: BusinessTx,
    input: { name: string; createdBy: string },
  ) => Promise<Row>;
  mergedIdOf: (row: Row) => string | null;
}

/** The concrete catalog bindings — hrm/ picks the row set it needs. */
export function skillCatalogOps(repo: CatalogRepository): CatalogOps<SkillRow> {
  return {
    findLiveByNormalized: (tx, n) => repo.findLiveSkillByNormalized(tx, n),
    findArchivedMergedByNormalized: (tx, n) =>
      repo.findArchivedMergedSkillByNormalized(tx, n),
    findById: (tx, id, forUpdate) => repo.findSkillById(tx, id, forUpdate),
    insert: (tx, input) =>
      repo.insertSkill(tx, { name: input.name, createdBy: input.createdBy }),
    mergedIdOf: (row) => row.mergedSkillId,
  };
}

export function qualificationTypeCatalogOps(
  repo: CatalogRepository,
): CatalogOps<QualificationTypeRow> {
  return {
    findLiveByNormalized: (tx, n) =>
      repo.findLiveQualificationTypeByNormalized(tx, n),
    findArchivedMergedByNormalized: (tx, n) =>
      repo.findArchivedMergedQualificationTypeByNormalized(tx, n),
    findById: (tx, id, forUpdate) =>
      repo.findQualificationTypeById(tx, id, forUpdate),
    insert: (tx, input) =>
      repo.insertQualificationType(tx, {
        name: input.name,
        createdBy: input.createdBy,
      }),
    mergedIdOf: (row) => row.mergedTypeId,
  };
}

export type CatalogResolution<Row> =
  | { kind: "attached"; row: Row }
  | { kind: "redirected"; row: Row; from: Row }
  | { kind: "created"; row: Row };

/**
 * Resolve a typed catalog name to the row it should write —
 * reuse > redirect > create, in that order.
 *
 * Lock discipline: the row being attached is taken FOR UPDATE before
 * the caller's insert — the same lock merge and archive hold. A merge
 * committing mid-resolution archives the candidate under the lock
 * wait; the re-check then falls through to the tombstone path (the
 * now-archived row IS the archived-merged match — its pointer is the
 * post-merge truth) and attaches the redirect target under the same
 * lock. Without it, a lookup that read the live row pre-merge would
 * attach the retired id: the FK check waits on the merge but only
 * tests existence, never visibility.
 */
export async function resolveCatalogRow<
  Row extends { id: string; name: string; deletedAt: Date | null },
>(
  tx: BusinessTx,
  ops: CatalogOps<Row>,
  name: string,
  createdBy: string,
): Promise<CatalogResolution<Row>> {
  const normalized = normalizeCatalogName(name);
  if (normalized === "") {
    const row = await ops.insert(tx, { name: name.trim(), createdBy });
    return { kind: "created", row };
  }
  const live = await ops.findLiveByNormalized(tx, normalized);
  if (live !== undefined) {
    const locked = await ops.findById(tx, live.id, true);
    if (locked !== undefined && locked.deletedAt === null) {
      return { kind: "attached", row: locked };
    }
  }
  const merged = await ops.findArchivedMergedByNormalized(tx, normalized);
  if (merged !== undefined) {
    const targetId = ops.mergedIdOf(merged);
    const target =
      targetId === null ? undefined : await ops.findById(tx, targetId, true);
    if (target !== undefined && target.deletedAt === null) {
      return { kind: "redirected", row: target, from: merged };
    }
  }
  const row = await ops.insert(tx, { name: name.trim(), createdBy });
  return { kind: "created", row };
}
