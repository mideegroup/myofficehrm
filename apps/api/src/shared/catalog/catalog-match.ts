import type { QualificationTypeRow, SkillRow } from "@myofficehrm/db-business";

import { normalizeCatalogName } from "@myofficehrm/db-business";

/**
 * The §6 catalog suggestion ranker + fuzzy scorer (P2-T8 catalog
 * retrofit) — the APP-SIDE half of the "exact → default → fuzzy →
 * archived-merged redirect" ordering.
 *
 * Fuzzy matching is app-side bigram Dice on `name_normalized` — NO
 * `pg_trgm` extension: the catalogs are tenant-local vocabularies
 * (hundreds of rows, not millions), the shared business schema carries
 * no extensions beyond what postgres ships, and an extension is a
 * heavier posture than the shape needs. Recorded decision.
 */

export { normalizeCatalogName };

/** Dice coefficient on character bigrams — 0..1. */
export function bigramSimilarity(a: string, b: string): number {
  if (a === b) return 1;
  if (a.length < 2 || b.length < 2) return 0;
  const grams = new Map<string, number>();
  for (let i = 0; i < a.length - 1; i++) {
    const g = a.slice(i, i + 2);
    grams.set(g, (grams.get(g) ?? 0) + 1);
  }
  let overlap = 0;
  for (let i = 0; i < b.length - 1; i++) {
    const g = b.slice(i, i + 2);
    const n = grams.get(g);
    if (n !== undefined && n > 0) {
      overlap++;
      grams.set(g, n - 1);
    }
  }
  return (2 * overlap) / (a.length - 1 + (b.length - 1));
}

/** Any catalog row's shared minimum shape (the `merged_*_id` pointer
 *  arrives here as `mergedIntoId` — the candidate shape is
 *  table-agnostic). */
export interface CatalogCandidate {
  id: string;
  name: string;
  nameNormalized: string;
  isDefault: boolean;
  deletedAt: Date | null;
  mergedIntoId: string | null;
}

export type CatalogSuggestionKind = "exact" | "default" | "fuzzy" | "redirect";

export interface CatalogSuggestion {
  kind: CatalogSuggestionKind;
  id: string;
  name: string;
  isDefault: boolean;
  /** `redirect` only — the live row this archived row merged into. */
  mergedInto?: { id: string; name: string };
}

/**
 * The picker ordering — exact normalized → `is_default` live → fuzzy
 * non-default live → archived-merged redirects (annotated). `query` is
 * the raw typed text; `rows` is the whole tenant catalog (live +
 * archived — the ranker partitions). Fuzzy threshold 0.35 keeps the
 * did-you-mean list tight without missing obvious variants.
 */
export function rankCatalogSuggestions(
  query: string,
  rows: CatalogCandidate[],
  opts?: { fuzzyThreshold?: number; limit?: number },
): { suggestions: CatalogSuggestion[]; canCreateNew: boolean } {
  const threshold = opts?.fuzzyThreshold ?? 0.35;
  const limit = opts?.limit ?? 20;
  const norm = normalizeCatalogName(query);
  const live = rows.filter((r) => r.deletedAt === null);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const suggestions: CatalogSuggestion[] = [];

  const exact =
    norm === "" ? undefined : live.find((r) => r.nameNormalized === norm);
  if (exact !== undefined) {
    suggestions.push({
      kind: "exact",
      id: exact.id,
      name: exact.name,
      isDefault: exact.isDefault,
    });
  }

  // A typed name matching a live redirect is not creatable either:
  // the write path follows the tombstone to its target (resolve), so
  // offering "add anyway" would promise a row the insert never makes.
  // Dead targets free the name — create is honest there.
  const redirectExact =
    norm === ""
      ? undefined
      : rows.find((r) => {
          if (r.deletedAt === null || r.mergedIntoId === null) return false;
          if (r.nameNormalized !== norm) return false;
          const target = byId.get(r.mergedIntoId);
          return target !== undefined && target.deletedAt === null;
        });
  // …and it is PINNED ahead of the ranked buckets — but ONLY when no
  // live row already covers the typed name: an exact live match makes
  // the redirect redundant (the write path attaches the live row, the
  // tombstone is history), and pinning it would displace a default or
  // fuzzy suggestion for nothing. When the name IS redirect-only it
  // is the one match the limit slice below must never drop — without
  // it the picker returns canCreateNew=false AND no matching option
  // (the target may not rank among fuzzy hits). A redundant redirect
  // can still surface via the score-filtered redirect bucket.
  const pinnedRedirect = exact === undefined ? redirectExact : undefined;
  if (pinnedRedirect !== undefined && pinnedRedirect.mergedIntoId !== null) {
    const target = byId.get(pinnedRedirect.mergedIntoId)!;
    suggestions.push({
      kind: "redirect",
      id: pinnedRedirect.id,
      name: pinnedRedirect.name,
      isDefault: false,
      mergedInto: { id: target.id, name: target.name },
    });
  }

  // Defaults are the picker's empty-query content — but with a query
  // typed they score-filter like fuzzy rows, or every `is_default` row
  // would crowd out the did-you-mean matches ahead of the limit slice.
  const defaults = live
    .filter((r) => r.isDefault && r.id !== exact?.id)
    .map((r) => ({ r, score: bigramSimilarity(norm, r.nameNormalized) }))
    .filter(({ score }) => norm === "" || score >= threshold)
    .sort((a, b) => b.score - a.score);
  for (const { r } of defaults) {
    suggestions.push({
      kind: "default",
      id: r.id,
      name: r.name,
      isDefault: true,
    });
  }

  if (norm !== "") {
    const fuzzy = live
      .filter((r) => !r.isDefault && r.id !== exact?.id)
      .map((r) => ({ r, score: bigramSimilarity(norm, r.nameNormalized) }))
      .filter(({ score }) => score >= threshold)
      .sort((a, b) => b.score - a.score);
    for (const { r } of fuzzy) {
      suggestions.push({
        kind: "fuzzy",
        id: r.id,
        name: r.name,
        isDefault: false,
      });
    }
  }

  // Redirects score-filter the same way — the merge history answering
  // "what did I used to call this" is query-shaped, not a dump. The
  // pinned exact redirect above is skipped here.
  for (const r of rows) {
    if (r.deletedAt === null || r.mergedIntoId === null) continue;
    if (r.id === pinnedRedirect?.id) continue;
    if (norm !== "" && bigramSimilarity(norm, r.nameNormalized) < threshold) {
      continue;
    }
    const target = byId.get(r.mergedIntoId);
    if (target === undefined || target.deletedAt !== null) continue;
    suggestions.push({
      kind: "redirect",
      id: r.id,
      name: r.name,
      isDefault: false,
      mergedInto: { id: target.id, name: target.name },
    });
  }

  return {
    suggestions: suggestions.slice(0, limit),
    // Nothing typed → nothing to offer "add anyway" for.
    canCreateNew:
      norm !== "" && exact === undefined && redirectExact === undefined,
  };
}

export function skillCandidate(r: SkillRow): CatalogCandidate {
  return {
    id: r.id,
    name: r.name,
    // generated column — never null at runtime; the mirror is the fallback.
    nameNormalized: r.nameNormalized ?? normalizeCatalogName(r.name),
    isDefault: r.isDefault,
    deletedAt: r.deletedAt,
    mergedIntoId: r.mergedSkillId,
  };
}

export function qualificationTypeCandidate(
  r: QualificationTypeRow,
): CatalogCandidate {
  return {
    id: r.id,
    name: r.name,
    nameNormalized: r.nameNormalized ?? normalizeCatalogName(r.name),
    isDefault: r.isDefault,
    deletedAt: r.deletedAt,
    mergedIntoId: r.mergedTypeId,
  };
}
