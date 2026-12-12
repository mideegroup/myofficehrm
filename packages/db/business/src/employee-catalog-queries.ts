import { and, asc, eq, isNotNull, isNull, ne, sql } from "drizzle-orm";

import type { BusinessTx } from "./executor.js";
import {
  employeeQualifications,
  employeeSkills,
  qualificationTypes,
  skills,
} from "./schema.js";

/**
 * employee-core §6 — the tenant-catalog pattern (P2-T8 retrofit): two
 * CONCRETE catalogs (`skills`, `qualification_types`), never one
 * polymorphic table. Shared shape:
 *
 *   • `name_normalized` is a GENERATED search key — punctuation →
 *     space, whitespace collapse, trim, lower. `UNIQUE (tenant_id,
 *     name_normalized) WHERE deleted_at IS NULL` binds the LIVE
 *     namespace only; archiving releases the name (no §10 code-style
 *     forever-reservation).
 *   • `is_default` is picker-suggestion visibility ONLY — never an
 *     approval gate; every live row is usable the instant it exists.
 *   • `merged_*_id` is a redirect tombstone — merge repoints all
 *     inbound references, sets the pointer, archives the source; the
 *     write path follows it ONE hop (merge-into-archived is forbidden,
 *     so no chain ever forms).
 *   • Lifecycle is §10's reference profile; inbound `employee_*`
 *     references force merge-first (RESTRICT backstops the gate).
 *
 * Name normalization is mirrored app-side by {@link normalizeCatalogName}
 * — the generated column's exact rule — so callers can WHERE on
 * `name_normalized` for the exact-match leg of reuse-on-write.
 */

export type SkillRow = typeof skills.$inferSelect;
export type QualificationTypeRow = typeof qualificationTypes.$inferSelect;

/**
 * The generated column's normalization rule, mirrored for WHERE
 * clauses: ASCII punctuation → space, whitespace runs → single space,
 * trim, lowercase. `[[:punct:]]` is the POSIX ASCII class
 * (`!"#$%&'()*+,-./:;<=>?@[\]^_`{|}~`) — non-ASCII punctuation is kept
 * by both sides of the mirror.
 */
export function normalizeCatalogName(name: string): string {
  return name
    .replace(/[!-/:-@[-`{-~]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

// ── Skills catalog ──────────────────────────────────────────────────

/** Catalog list for suggestion ranking + admin browse — all states;
 *  callers partition live/archived/purged themselves (the live unique
 *  makes deleted_at the partition key; `merged_skill_id` marks the
 *  archived-merged redirect rows). */
export async function listSkills(tx: BusinessTx): Promise<SkillRow[]> {
  return tx.select().from(skills).orderBy(asc(skills.nameNormalized));
}

export async function findSkillById(
  tx: BusinessTx,
  id: string,
  forUpdate = false,
): Promise<SkillRow | undefined> {
  const q = tx
    .select()
    .from(skills)
    .where(eq(skills.id, id))
    .limit(1)
    .$dynamic();
  const rows = await (forUpdate ? q.for("update") : q);
  return rows[0];
}

/** Exact live match — the reuse-on-write attach leg. */
export async function findLiveSkillByNormalized(
  tx: BusinessTx,
  nameNormalized: string,
): Promise<SkillRow | undefined> {
  const rows = await tx
    .select()
    .from(skills)
    .where(
      and(eq(skills.nameNormalized, nameNormalized), isNull(skills.deletedAt)),
    )
    .limit(1);
  return rows[0];
}

export interface InsertSkillInput {
  name: string;
  category?: string | null | undefined;
  isDefault?: boolean | undefined;
  createdBy?: string | null | undefined;
}

/**
 * Reuse-on-write upsert: insert `is_default=false` unless a live row
 * already holds the normalized name — `ON CONFLICT … WHERE deleted_at
 * IS NULL DO NOTHING` targets the partial unique, so a concurrent
 * same-name insert returns the same row (never a duplicate live row).
 */
export async function insertSkill(
  tx: BusinessTx,
  tenantId: string,
  input: InsertSkillInput,
): Promise<SkillRow> {
  const inserted = await tx
    .insert(skills)
    .values({
      tenantId,
      name: input.name,
      category: input.category ?? null,
      isDefault: input.isDefault ?? false,
      createdBy: input.createdBy ?? null,
    })
    .onConflictDoNothing({
      target: [skills.tenantId, skills.nameNormalized],
      where: isNull(skills.deletedAt),
    })
    .returning();
  if (inserted[0] !== undefined) return inserted[0];
  const existing = await findLiveSkillByNormalized(
    tx,
    normalizeCatalogName(input.name),
  );
  if (existing === undefined) {
    // The only way to land here is a row that exists but archived
    // between conflict-check and select — retry once is not worth it;
    // surface plainly.
    throw new Error("insertSkill: conflict row not live after insert");
  }
  return existing;
}

export interface UpdateSkillPatch {
  name?: string | undefined;
  category?: string | null | undefined;
  isDefault?: boolean | undefined;
  mergedSkillId?: string | null | undefined;
  active?: boolean | undefined;
  deletedAt?: Date | null | undefined;
  purgedAt?: Date | null | undefined;
  deletedBy?: string | null | undefined;
  updatedBy?: string | null | undefined;
}

export async function updateSkill(
  tx: BusinessTx,
  id: string,
  patch: UpdateSkillPatch,
): Promise<SkillRow | undefined> {
  const rows = await tx
    .update(skills)
    .set({
      ...patch,
      rowversion: sql`${skills.rowversion} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(skills.id, id))
    .returning();
  return rows[0];
}

export async function deleteSkill(
  tx: BusinessTx,
  id: string,
): Promise<boolean> {
  const rows = await tx
    .delete(skills)
    .where(eq(skills.id, id))
    .returning({ id: skills.id });
  return rows.length > 0;
}

/** Inbound-reference count for the lifecycle gate (employee_skills). */
export async function countEmployeeSkillsBySkill(
  tx: BusinessTx,
  skillId: string,
): Promise<number> {
  const rows = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(employeeSkills)
    .where(eq(employeeSkills.skillId, skillId));
  return rows[0]?.count ?? 0;
}

const SKILL_LEVEL_ORDINAL: readonly string[] = [
  "beginner",
  "intermediate",
  "advanced",
  "expert",
];

/**
 * Merge repoint — employee_skills → the merge target, in-call order
 * guaranteed by the service's tx. The `UNIQUE (employee, skill)`
 * invariant makes collisions well-defined: an employee holding BOTH
 * from+to keeps the TARGET row at max(level, years_of_experience) and
 * the source's row dies; every other row repoints. Returns the counts
 * for the audit payload.
 */
export async function repointEmployeeSkills(
  tx: BusinessTx,
  fromSkillId: string,
  toSkillId: string,
  actorId?: string,
): Promise<{ repointed: number; deduped: number }> {
  const fromRows = await tx
    .select()
    .from(employeeSkills)
    .where(eq(employeeSkills.skillId, fromSkillId));
  let deduped = 0;
  for (const loser of fromRows) {
    const target = (
      await tx
        .select()
        .from(employeeSkills)
        .where(
          and(
            eq(employeeSkills.employeeId, loser.employeeId),
            eq(employeeSkills.skillId, toSkillId),
          ),
        )
        .limit(1)
    )[0];
    if (target === undefined) continue;
    const level =
      SKILL_LEVEL_ORDINAL.indexOf(loser.level) >
      SKILL_LEVEL_ORDINAL.indexOf(target.level)
        ? loser.level
        : target.level;
    const years =
      loser.yearsOfExperience === null
        ? target.yearsOfExperience
        : target.yearsOfExperience === null ||
            Number(loser.yearsOfExperience) > Number(target.yearsOfExperience)
          ? loser.yearsOfExperience
          : target.yearsOfExperience;
    await tx
      .update(employeeSkills)
      .set({
        rowversion: sql`${employeeSkills.rowversion} + 1`,
        level,
        yearsOfExperience: years,
        ...(actorId === undefined ? {} : { updatedBy: actorId }),
        updatedAt: new Date(),
      })
      .where(eq(employeeSkills.id, target.id));
    await tx.delete(employeeSkills).where(eq(employeeSkills.id, loser.id));
    deduped++;
  }
  const repointed = await tx
    .update(employeeSkills)
    .set({
      rowversion: sql`${employeeSkills.rowversion} + 1`,
      skillId: toSkillId,
      ...(actorId === undefined ? {} : { updatedBy: actorId }),
      updatedAt: new Date(),
    })
    .where(eq(employeeSkills.skillId, fromSkillId))
    .returning({ id: employeeSkills.id });
  return { repointed: repointed.length, deduped };
}

/**
 * Merge repoint — inbound catalog ALIASES → the merge target. Rows that
 * merged INTO the source carry `merged_skill_id = from`; archiving the
 * source without repointing them strands each pointer on an archived
 * intermediate the one-hop redirect rejects (the name then silently
 * re-creates). Runs inside the merge tx, before the tombstone lands —
 * after this the source holds zero inbound aliases. The target itself
 * is excluded: a row still carrying a stale pointer at the source
 * (a restored tombstone restore should have cleared — belt-and-braces)
 * must never be rewritten as an alias OF ITSELF.
 */
export async function repointSkillAliases(
  tx: BusinessTx,
  fromSkillId: string,
  toSkillId: string,
  actorId?: string,
): Promise<number> {
  const rows = await tx
    .update(skills)
    .set({
      rowversion: sql`${skills.rowversion} + 1`,
      mergedSkillId: toSkillId,
      ...(actorId === undefined ? {} : { updatedBy: actorId }),
      updatedAt: new Date(),
    })
    .where(and(eq(skills.mergedSkillId, fromSkillId), ne(skills.id, toSkillId)))
    .returning({ id: skills.id });
  return rows.length;
}

/** Inbound-alias count for the lifecycle gate — merge tombstones that
 *  still redirect through this row (a merge target's aliases make it
 *  referenced: archive/hard-delete must merge-first, never strand a
 *  pointer on a dead row). Tombstones only — a live row never reads
 *  as an alias (restore clears the pointer; a stray one is corruption,
 *  not a reference). */
export async function countSkillAliases(
  tx: BusinessTx,
  skillId: string,
): Promise<number> {
  const rows = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(skills)
    .where(and(eq(skills.mergedSkillId, skillId), isNotNull(skills.deletedAt)));
  return rows[0]?.count ?? 0;
}

// ── Qualification-types catalog ─────────────────────────────────────

export async function listQualificationTypes(
  tx: BusinessTx,
): Promise<QualificationTypeRow[]> {
  return tx
    .select()
    .from(qualificationTypes)
    .orderBy(asc(qualificationTypes.nameNormalized));
}

export async function findQualificationTypeById(
  tx: BusinessTx,
  id: string,
  forUpdate = false,
): Promise<QualificationTypeRow | undefined> {
  const q = tx
    .select()
    .from(qualificationTypes)
    .where(eq(qualificationTypes.id, id))
    .limit(1)
    .$dynamic();
  const rows = await (forUpdate ? q.for("update") : q);
  return rows[0];
}

export async function findLiveQualificationTypeByNormalized(
  tx: BusinessTx,
  nameNormalized: string,
): Promise<QualificationTypeRow | undefined> {
  const rows = await tx
    .select()
    .from(qualificationTypes)
    .where(
      and(
        eq(qualificationTypes.nameNormalized, nameNormalized),
        isNull(qualificationTypes.deletedAt),
      ),
    )
    .limit(1);
  return rows[0];
}

export interface InsertQualificationTypeInput {
  name: string;
  isDefault?: boolean | undefined;
  createdBy?: string | null | undefined;
}

export async function insertQualificationType(
  tx: BusinessTx,
  tenantId: string,
  input: InsertQualificationTypeInput,
): Promise<QualificationTypeRow> {
  const inserted = await tx
    .insert(qualificationTypes)
    .values({
      tenantId,
      name: input.name,
      isDefault: input.isDefault ?? false,
      createdBy: input.createdBy ?? null,
    })
    .onConflictDoNothing({
      target: [qualificationTypes.tenantId, qualificationTypes.nameNormalized],
      where: isNull(qualificationTypes.deletedAt),
    })
    .returning();
  if (inserted[0] !== undefined) return inserted[0];
  const existing = await findLiveQualificationTypeByNormalized(
    tx,
    normalizeCatalogName(input.name),
  );
  if (existing === undefined) {
    throw new Error(
      "insertQualificationType: conflict row not live after insert",
    );
  }
  return existing;
}

/** Idempotent ensure for the provisioning seed — the starter vocab
 *  re-insert converges on the live partial unique. */
export async function ensureQualificationType(
  tx: BusinessTx,
  tenantId: string,
  input: InsertQualificationTypeInput,
): Promise<QualificationTypeRow> {
  return insertQualificationType(tx, tenantId, input);
}

export interface UpdateQualificationTypePatch {
  name?: string | undefined;
  isDefault?: boolean | undefined;
  mergedTypeId?: string | null | undefined;
  active?: boolean | undefined;
  deletedAt?: Date | null | undefined;
  purgedAt?: Date | null | undefined;
  deletedBy?: string | null | undefined;
  updatedBy?: string | null | undefined;
}

export async function updateQualificationType(
  tx: BusinessTx,
  id: string,
  patch: UpdateQualificationTypePatch,
): Promise<QualificationTypeRow | undefined> {
  const rows = await tx
    .update(qualificationTypes)
    .set({
      ...patch,
      rowversion: sql`${qualificationTypes.rowversion} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(qualificationTypes.id, id))
    .returning();
  return rows[0];
}

export async function deleteQualificationType(
  tx: BusinessTx,
  id: string,
): Promise<boolean> {
  const rows = await tx
    .delete(qualificationTypes)
    .where(eq(qualificationTypes.id, id))
    .returning({ id: qualificationTypes.id });
  return rows.length > 0;
}

/** Purge the context tenant's qualification types — fixture/retention
 *  cleanup (the `deleteTenantSettings` shape: the pinned tenant
 *  context scopes the delete). */
export async function deleteQualificationTypes(tx: BusinessTx): Promise<void> {
  await tx.delete(qualificationTypes);
}

export async function countEmployeeQualificationsByType(
  tx: BusinessTx,
  typeId: string,
): Promise<number> {
  const rows = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(employeeQualifications)
    .where(eq(employeeQualifications.qualificationTypeId, typeId));
  return rows[0]?.count ?? 0;
}

/**
 * Merge repoint — employee_qualifications → the merge target. NO dedupe
 * unique exists here (an employee legitimately holds two BScs), so the
 * repoint is collision-free by design — a straight UPDATE.
 */
export async function repointEmployeeQualifications(
  tx: BusinessTx,
  fromTypeId: string,
  toTypeId: string,
  actorId?: string,
): Promise<number> {
  const rows = await tx
    .update(employeeQualifications)
    .set({
      rowversion: sql`${employeeQualifications.rowversion} + 1`,
      qualificationTypeId: toTypeId,
      ...(actorId === undefined ? {} : { updatedBy: actorId }),
      updatedAt: new Date(),
    })
    .where(eq(employeeQualifications.qualificationTypeId, fromTypeId))
    .returning({ id: employeeQualifications.id });
  return rows.length;
}

/** Inbound-alias repoint — the qualification-type twin of
 *  {@link repointSkillAliases} (same stranding defect, same fix). */
export async function repointQualificationTypeAliases(
  tx: BusinessTx,
  fromTypeId: string,
  toTypeId: string,
  actorId?: string,
): Promise<number> {
  const rows = await tx
    .update(qualificationTypes)
    .set({
      rowversion: sql`${qualificationTypes.rowversion} + 1`,
      mergedTypeId: toTypeId,
      ...(actorId === undefined ? {} : { updatedBy: actorId }),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(qualificationTypes.mergedTypeId, fromTypeId),
        ne(qualificationTypes.id, toTypeId),
      ),
    )
    .returning({ id: qualificationTypes.id });
  return rows.length;
}

/** Inbound-alias count — the qualification-type twin of
 *  {@link countSkillAliases} (tombstones only, same rule). */
export async function countQualificationTypeAliases(
  tx: BusinessTx,
  typeId: string,
): Promise<number> {
  const rows = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(qualificationTypes)
    .where(
      and(
        eq(qualificationTypes.mergedTypeId, typeId),
        isNotNull(qualificationTypes.deletedAt),
      ),
    );
  return rows[0]?.count ?? 0;
}

/** Archived-merged redirect lookup — an archived row whose
 *  normalized name matches carries `merged_*_id`; the write path
 *  follows it ONE hop to the live target. */
export async function findArchivedMergedSkillByNormalized(
  tx: BusinessTx,
  nameNormalized: string,
): Promise<SkillRow | undefined> {
  const rows = await tx
    .select()
    .from(skills)
    .where(
      and(
        eq(skills.nameNormalized, nameNormalized),
        isNotNull(skills.deletedAt),
        isNotNull(skills.mergedSkillId),
      ),
    )
    .limit(1);
  return rows[0];
}

export async function findArchivedMergedQualificationTypeByNormalized(
  tx: BusinessTx,
  nameNormalized: string,
): Promise<QualificationTypeRow | undefined> {
  const rows = await tx
    .select()
    .from(qualificationTypes)
    .where(
      and(
        eq(qualificationTypes.nameNormalized, nameNormalized),
        isNotNull(qualificationTypes.deletedAt),
        isNotNull(qualificationTypes.mergedTypeId),
      ),
    )
    .limit(1);
  return rows[0];
}
