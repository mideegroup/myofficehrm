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
 * Lock discipline: candidates are taken FOR UPDATE in pointer order —
 * the same order a merge takes its row locks (inbound aliases first,
 * the source's tombstone last) — so the walk can never wait on a row
 * whose holder waits on this one. Each locked row's `merged_*_id` is
 * the committed post-merge truth: a candidate archived during the lock
 * wait hands the walk its new target instead of letting the name
 * re-create through a redirect that still resolves live. A dead end —
 * the row hard-deleted, or archived without a merge — frees the name
 * for the insert below.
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

  // The name's entry point: a live row wins, else the archived-merged
  // tombstone whose pointer the walk follows, else free namespace.
  let candidateId: string | undefined;
  let from: Row | undefined;
  const live = await ops.findLiveByNormalized(tx, normalized);
  if (live !== undefined) {
    candidateId = live.id;
  } else {
    const merged = await ops.findArchivedMergedByNormalized(tx, normalized);
    if (merged !== undefined) {
      from = merged;
      candidateId = ops.mergedIdOf(merged) ?? undefined;
    }
  }

  for (let hop = 0; candidateId !== undefined && hop < 8; hop++) {
    const locked = await ops.findById(tx, candidateId, true);
    if (locked !== undefined && locked.deletedAt === null) {
      return from === undefined
        ? { kind: "attached", row: locked }
        : { kind: "redirected", row: locked, from };
    }
    // Dead end — hard-deleted mid-wait, or archived without a merge.
    // Either frees the NAME — but archived rows don't reserve their
    // name, so an OLDER same-name redirect may still point at a live
    // row (the live unique doesn't cover it). When the walk started
    // on a live row, check that tombstone once before creating a
    // duplicate that would shadow it; a tombstone the walk already
    // followed is dead and frees the name outright.
    const next = locked === undefined ? null : ops.mergedIdOf(locked);
    if (next !== null) {
      // A live candidate that archived mid-wait IS the name's
      // tombstone — follow its committed pointer.
      from = from ?? locked;
      candidateId = next;
      continue;
    }
    if (from === undefined) {
      const merged = await ops.findArchivedMergedByNormalized(tx, normalized);
      if (merged !== undefined) {
        from = merged;
        candidateId = ops.mergedIdOf(merged) ?? undefined;
        continue;
      }
    }
    break;
  }

  const row = await ops.insert(tx, { name: name.trim(), createdBy });
  return { kind: "created", row };
}
