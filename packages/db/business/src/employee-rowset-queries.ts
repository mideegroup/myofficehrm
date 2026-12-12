import { and, asc, desc, eq, isNull, lte, gte, sql } from "drizzle-orm";

import type { BusinessTx } from "./executor.js";
import {
  delegations,
  emergencyContacts,
  employeeDependants,
  employeeNotes,
  employeeQualifications,
  employeeSkills,
  qualificationTypes,
  skills,
} from "./schema.js";

/**
 * employee-core §6 — the employee-owned row set (P2-T8): EmployeeNote,
 * EmergencyContact, EmployeeDependent, Skill, Qualification, Delegation.
 * All CASCADE-parented to `employees` (valueless without the parent,
 * the `addresses` precedent — no §10 visibility columns; they die with
 * the parent). EmployeeNote rides the `notes` field group; the rest
 * ride base `employee:read`/`employee:write`. Delegation is coverage,
 * never a grant — its rows are consulted by approver resolution and
 * never write to user_roles/role_permissions/principal.permissions.
 */

export type EmployeeNoteRow = typeof employeeNotes.$inferSelect;
export type EmergencyContactRow = typeof emergencyContacts.$inferSelect;
export type EmployeeDependantRow = typeof employeeDependants.$inferSelect;
export type EmployeeSkillRow = typeof employeeSkills.$inferSelect;
export type EmployeeQualificationRow =
  typeof employeeQualifications.$inferSelect;
export type DelegationRow = typeof delegations.$inferSelect;

// ── EmployeeNote ────────────────────────────────────────────────────

export async function listEmployeeNotes(
  tx: BusinessTx,
  employeeId: string,
): Promise<EmployeeNoteRow[]> {
  return tx
    .select()
    .from(employeeNotes)
    .where(eq(employeeNotes.employeeId, employeeId))
    .orderBy(desc(employeeNotes.pinned), desc(employeeNotes.createdAt));
}

export async function findEmployeeNoteById(
  tx: BusinessTx,
  id: string,
  forUpdate = false,
): Promise<EmployeeNoteRow | undefined> {
  const q = tx
    .select()
    .from(employeeNotes)
    .where(eq(employeeNotes.id, id))
    .limit(1)
    .$dynamic();
  const rows = await (forUpdate ? q.for("update") : q);
  return rows[0];
}

export interface InsertEmployeeNoteInput {
  employeeId: string;
  authorId: string;
  body: string;
  pinned?: boolean | undefined;

  createdBy?: string | null | undefined;
}

export async function insertEmployeeNote(
  tx: BusinessTx,
  tenantId: string,
  input: InsertEmployeeNoteInput,
): Promise<EmployeeNoteRow> {
  const rows = await tx
    .insert(employeeNotes)
    .values({ tenantId, ...input })
    .returning();
  return rows[0]!;
}

export interface UpdateEmployeeNotePatch {
  body?: string | undefined;
  pinned?: boolean | undefined;

  updatedBy?: string | null | undefined;
}

export async function updateEmployeeNote(
  tx: BusinessTx,
  id: string,
  patch: UpdateEmployeeNotePatch,
): Promise<EmployeeNoteRow | undefined> {
  const rows = await tx
    .update(employeeNotes)
    .set({
      ...patch,
      rowversion: sql`${employeeNotes.rowversion} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(employeeNotes.id, id))
    .returning();
  return rows[0];
}

export async function deleteEmployeeNote(
  tx: BusinessTx,
  id: string,
): Promise<boolean> {
  const rows = await tx
    .delete(employeeNotes)
    .where(eq(employeeNotes.id, id))
    .returning({ id: employeeNotes.id });
  return rows.length > 0;
}

// ── EmergencyContact ────────────────────────────────────────────────

export async function listEmergencyContacts(
  tx: BusinessTx,
  employeeId: string,
): Promise<EmergencyContactRow[]> {
  return tx
    .select()
    .from(emergencyContacts)
    .where(eq(emergencyContacts.employeeId, employeeId))
    .orderBy(desc(emergencyContacts.isPrimary), asc(emergencyContacts.name));
}

export async function findEmergencyContactById(
  tx: BusinessTx,
  id: string,
  forUpdate = false,
): Promise<EmergencyContactRow | undefined> {
  const q = tx
    .select()
    .from(emergencyContacts)
    .where(eq(emergencyContacts.id, id))
    .limit(1)
    .$dynamic();
  const rows = await (forUpdate ? q.for("update") : q);
  return rows[0];
}

export interface InsertEmergencyContactInput {
  employeeId: string;
  name: string;
  relationship: string;
  phone: string;
  altPhone?: string | null | undefined;
  email?: string | null | undefined;
  isPrimary?: boolean | undefined;
  idempotencyKey?: string | null | undefined;

  createdBy?: string | null | undefined;
}

export async function insertEmergencyContact(
  tx: BusinessTx,
  tenantId: string,
  input: InsertEmergencyContactInput,
): Promise<EmergencyContactRow> {
  const rows = await tx
    .insert(emergencyContacts)
    .values({ tenantId, ...input })
    .returning();
  return rows[0]!;
}

/** The §13 §5 replay lookup — the ESS create's `Idempotency-Key`
 *  scoped to the caller's own employee (the unique's scope): a retry
 *  re-reads its first mint by key instead of inserting a sibling. */
export async function findEmergencyContactByIdempotencyKey(
  tx: BusinessTx,
  employeeId: string,
  idempotencyKey: string,
): Promise<EmergencyContactRow | undefined> {
  const rows = await tx
    .select()
    .from(emergencyContacts)
    .where(
      and(
        eq(emergencyContacts.employeeId, employeeId),
        eq(emergencyContacts.idempotencyKey, idempotencyKey),
      ),
    )
    .limit(1);
  return rows[0];
}

export interface UpdateEmergencyContactPatch {
  name?: string | undefined;
  relationship?: string | undefined;
  phone?: string | undefined;
  altPhone?: string | null | undefined;
  email?: string | null | undefined;
  isPrimary?: boolean | undefined;

  updatedBy?: string | null | undefined;
}

export async function updateEmergencyContact(
  tx: BusinessTx,
  id: string,
  patch: UpdateEmergencyContactPatch,
): Promise<EmergencyContactRow | undefined> {
  const rows = await tx
    .update(emergencyContacts)
    .set({
      ...patch,
      rowversion: sql`${emergencyContacts.rowversion} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(emergencyContacts.id, id))
    .returning();
  return rows[0];
}

export async function deleteEmergencyContact(
  tx: BusinessTx,
  id: string,
): Promise<boolean> {
  const rows = await tx
    .delete(emergencyContacts)
    .where(eq(emergencyContacts.id, id))
    .returning({ id: emergencyContacts.id });
  return rows.length > 0;
}

// ── EmployeeDependent ───────────────────────────────────────────────

export async function listEmployeeDependants(
  tx: BusinessTx,
  employeeId: string,
): Promise<EmployeeDependantRow[]> {
  return tx
    .select()
    .from(employeeDependants)
    .where(eq(employeeDependants.employeeId, employeeId))
    .orderBy(asc(employeeDependants.name));
}

export async function findEmployeeDependantById(
  tx: BusinessTx,
  id: string,
  forUpdate = false,
): Promise<EmployeeDependantRow | undefined> {
  const q = tx
    .select()
    .from(employeeDependants)
    .where(eq(employeeDependants.id, id))
    .limit(1)
    .$dynamic();
  const rows = await (forUpdate ? q.for("update") : q);
  return rows[0];
}

export interface InsertEmployeeDependantInput {
  employeeId: string;
  name: string;
  relationship: string;
  dateOfBirth: string;
  coversFrom?: string | null | undefined;
  coversTo?: string | null | undefined;
  idempotencyKey?: string | null | undefined;

  createdBy?: string | null | undefined;
}

export async function insertEmployeeDependant(
  tx: BusinessTx,
  tenantId: string,
  input: InsertEmployeeDependantInput,
): Promise<EmployeeDependantRow> {
  const rows = await tx
    .insert(employeeDependants)
    .values({ tenantId, ...input })
    .returning();
  return rows[0]!;
}

/** The §13 §5 replay lookup — same scoping as the contact twin. */
export async function findEmployeeDependantByIdempotencyKey(
  tx: BusinessTx,
  employeeId: string,
  idempotencyKey: string,
): Promise<EmployeeDependantRow | undefined> {
  const rows = await tx
    .select()
    .from(employeeDependants)
    .where(
      and(
        eq(employeeDependants.employeeId, employeeId),
        eq(employeeDependants.idempotencyKey, idempotencyKey),
      ),
    )
    .limit(1);
  return rows[0];
}

export interface UpdateEmployeeDependantPatch {
  name?: string | undefined;
  relationship?: string | undefined;
  dateOfBirth?: string | undefined;
  coversFrom?: string | null | undefined;
  coversTo?: string | null | undefined;

  updatedBy?: string | null | undefined;
}

export async function updateEmployeeDependant(
  tx: BusinessTx,
  id: string,
  patch: UpdateEmployeeDependantPatch,
): Promise<EmployeeDependantRow | undefined> {
  const rows = await tx
    .update(employeeDependants)
    .set({
      ...patch,
      rowversion: sql`${employeeDependants.rowversion} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(employeeDependants.id, id))
    .returning();
  return rows[0];
}

export async function deleteEmployeeDependant(
  tx: BusinessTx,
  id: string,
): Promise<boolean> {
  const rows = await tx
    .delete(employeeDependants)
    .where(eq(employeeDependants.id, id))
    .returning({ id: employeeDependants.id });
  return rows.length > 0;
}

// ── Skill ───────────────────────────────────────────────────────────

export type SkillLevel = "beginner" | "intermediate" | "advanced" | "expert";

/** The row + its catalog display name (skills are never hard-deleted
 *  while referenced — RESTRICT + the merge-first archive gate — so the
 *  inner join always resolves). */
export interface EmployeeSkillWithName {
  row: EmployeeSkillRow;
  skillName: string;
}

export async function listEmployeeSkills(
  tx: BusinessTx,
  employeeId: string,
): Promise<EmployeeSkillWithName[]> {
  const rows = await tx
    .select({ row: employeeSkills, skillName: skills.name })
    .from(employeeSkills)
    .innerJoin(
      skills,
      and(
        eq(skills.tenantId, employeeSkills.tenantId),
        eq(skills.id, employeeSkills.skillId),
      ),
    )
    .where(eq(employeeSkills.employeeId, employeeId))
    .orderBy(asc(skills.nameNormalized));
  return rows;
}

export async function findEmployeeSkillById(
  tx: BusinessTx,
  id: string,
  forUpdate = false,
): Promise<EmployeeSkillWithName | undefined> {
  const q = tx
    .select({ row: employeeSkills, skillName: skills.name })
    .from(employeeSkills)
    .innerJoin(
      skills,
      and(
        eq(skills.tenantId, employeeSkills.tenantId),
        eq(skills.id, employeeSkills.skillId),
      ),
    )
    .where(eq(employeeSkills.id, id))
    .limit(1)
    .$dynamic();
  const rows = await (forUpdate ? q.for("update") : q);
  return rows[0];
}

export interface InsertEmployeeSkillInput {
  employeeId: string;
  skillId: string;
  level: SkillLevel;
  yearsOfExperience?: string | null | undefined;

  createdBy?: string | null | undefined;
}

export async function insertEmployeeSkill(
  tx: BusinessTx,
  tenantId: string,
  input: InsertEmployeeSkillInput,
): Promise<EmployeeSkillRow> {
  const rows = await tx
    .insert(employeeSkills)
    .values({ tenantId, ...input })
    .returning();
  return rows[0]!;
}

export interface UpdateEmployeeSkillPatch {
  skillId?: string | undefined;
  level?: SkillLevel | undefined;
  yearsOfExperience?: string | null | undefined;

  updatedBy?: string | null | undefined;
}

export async function updateEmployeeSkill(
  tx: BusinessTx,
  id: string,
  patch: UpdateEmployeeSkillPatch,
): Promise<EmployeeSkillRow | undefined> {
  const rows = await tx
    .update(employeeSkills)
    .set({
      ...patch,
      rowversion: sql`${employeeSkills.rowversion} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(employeeSkills.id, id))
    .returning();
  return rows[0];
}

export async function deleteEmployeeSkill(
  tx: BusinessTx,
  id: string,
): Promise<boolean> {
  const rows = await tx
    .delete(employeeSkills)
    .where(eq(employeeSkills.id, id))
    .returning({ id: employeeSkills.id });
  return rows.length > 0;
}

// ── Qualification ───────────────────────────────────────────────────

export interface EmployeeQualificationWithType {
  row: EmployeeQualificationRow;
  typeName: string;
}

export async function listEmployeeQualifications(
  tx: BusinessTx,
  employeeId: string,
): Promise<EmployeeQualificationWithType[]> {
  return tx
    .select({ row: employeeQualifications, typeName: qualificationTypes.name })
    .from(employeeQualifications)
    .innerJoin(
      qualificationTypes,
      and(
        eq(qualificationTypes.tenantId, employeeQualifications.tenantId),
        eq(qualificationTypes.id, employeeQualifications.qualificationTypeId),
      ),
    )
    .where(eq(employeeQualifications.employeeId, employeeId))
    .orderBy(
      asc(qualificationTypes.nameNormalized),
      asc(employeeQualifications.title),
    );
}

export async function findEmployeeQualificationById(
  tx: BusinessTx,
  id: string,
  forUpdate = false,
): Promise<EmployeeQualificationWithType | undefined> {
  const q = tx
    .select({ row: employeeQualifications, typeName: qualificationTypes.name })
    .from(employeeQualifications)
    .innerJoin(
      qualificationTypes,
      and(
        eq(qualificationTypes.tenantId, employeeQualifications.tenantId),
        eq(qualificationTypes.id, employeeQualifications.qualificationTypeId),
      ),
    )
    .where(eq(employeeQualifications.id, id))
    .limit(1)
    .$dynamic();
  const rows = await (forUpdate ? q.for("update") : q);
  return rows[0];
}

export interface InsertEmployeeQualificationInput {
  employeeId: string;
  qualificationTypeId: string;
  title: string;
  institution?: string | null | undefined;
  field?: string | null | undefined;
  completedAt?: string | null | undefined;
  expiryDate?: string | null | undefined;
  attachmentFileObjectId?: string | null | undefined;

  createdBy?: string | null | undefined;
}

export async function insertEmployeeQualification(
  tx: BusinessTx,
  tenantId: string,
  input: InsertEmployeeQualificationInput,
): Promise<EmployeeQualificationRow> {
  const rows = await tx
    .insert(employeeQualifications)
    .values({ tenantId, ...input })
    .returning();
  return rows[0]!;
}

export interface UpdateEmployeeQualificationPatch {
  title?: string | undefined;
  institution?: string | null | undefined;
  field?: string | null | undefined;
  completedAt?: string | null | undefined;
  expiryDate?: string | null | undefined;
  attachmentFileObjectId?: string | null | undefined;

  updatedBy?: string | null | undefined;
}

export async function updateEmployeeQualification(
  tx: BusinessTx,
  id: string,
  patch: UpdateEmployeeQualificationPatch,
): Promise<EmployeeQualificationRow | undefined> {
  const rows = await tx
    .update(employeeQualifications)
    .set({
      ...patch,
      rowversion: sql`${employeeQualifications.rowversion} + 1`,
      updatedAt: new Date(),
    })
    .where(eq(employeeQualifications.id, id))
    .returning();
  return rows[0];
}

export async function deleteEmployeeQualification(
  tx: BusinessTx,
  id: string,
): Promise<boolean> {
  const rows = await tx
    .delete(employeeQualifications)
    .where(eq(employeeQualifications.id, id))
    .returning({ id: employeeQualifications.id });
  return rows.length > 0;
}

/** Inbound anchors on a FileObject — `attachment_file_object_id`
 *  RESTRICTs the file's removal, so the document hard-delete gate
 *  counts these as references (a referenced file archives, never
 *  hard-deletes — §10). */
export async function countEmployeeQualificationsByFileObject(
  tx: BusinessTx,
  fileObjectId: string,
): Promise<number> {
  const rows = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(employeeQualifications)
    .where(eq(employeeQualifications.attachmentFileObjectId, fileObjectId));
  return rows[0]?.count ?? 0;
}

// ── Delegation ──────────────────────────────────────────────────────

export type DelegationScope = "leaveApprovals" | "attendanceApprovals" | "all";

/**
 * Serializes delegation writes per (delegator, scope) — the §9 overlap
 * guard's lock half (a delegator's coverage rows are checked-and-inserted
 * atomically; different delegators/scopes stay concurrent). Two-int
 * `pg_advisory_xact_lock` — same discipline as `acquireHierarchyLock`.
 */
export async function acquireDelegationLock(
  tx: BusinessTx,
  delegatorId: string,
  scope: DelegationScope,
): Promise<void> {
  await tx.execute(
    sql`SELECT pg_advisory_xact_lock(
          hashtext(${delegatorId}),
          hashtext(${scope}))`,
  );
}

export async function listDelegationsByDelegator(
  tx: BusinessTx,
  delegatorId: string,
): Promise<DelegationRow[]> {
  return tx
    .select()
    .from(delegations)
    .where(eq(delegations.delegatorId, delegatorId))
    .orderBy(desc(delegations.fromDate), asc(delegations.id));
}

export async function findDelegationById(
  tx: BusinessTx,
  id: string,
  forUpdate = false,
): Promise<DelegationRow | undefined> {
  const q = tx
    .select()
    .from(delegations)
    .where(eq(delegations.id, id))
    .limit(1)
    .$dynamic();
  const rows = await (forUpdate ? q.for("update") : q);
  return rows[0];
}

/**
 * §6's overlap rule — a delegation conflicts with another iff same
 * delegator AND same scope AND live (not revoked) AND the inclusive
 * windows `[from_date, to_date]` intersect.
 */
export async function findOverlappingDelegation(
  tx: BusinessTx,
  input: {
    delegatorId: string;
    scope: DelegationScope;
    fromDate: string;
    toDate: string;
    excludeId?: string | undefined;
  },
): Promise<DelegationRow | undefined> {
  const rows = await tx
    .select()
    .from(delegations)
    .where(
      and(
        eq(delegations.delegatorId, input.delegatorId),
        eq(delegations.scope, input.scope),
        isNull(delegations.revokedAt),
        lte(delegations.fromDate, input.toDate),
        gte(delegations.toDate, input.fromDate),
        input.excludeId === undefined
          ? undefined
          : sql`${delegations.id} <> ${input.excludeId}`,
      ),
    )
    .limit(1);
  return rows[0];
}

/**
 * The coverage lookup approver resolution consumes (`03` §9): live,
 * in-window delegations for a delegator covering `scope` — a row with
 * scope `all` covers every scope. Returns DISTINCT delegate employee
 * ids (a delegate reachable through both a scoped row and `all` is
 * one answer). Expired and revoked rows never resolve — expiry is
 * date-driven.
 */
export async function resolveDelegationCoverage(
  tx: BusinessTx,
  delegatorId: string,
  scope: Exclude<DelegationScope, "all">,
  onDate: string,
): Promise<string[]> {
  const rows = await tx
    .selectDistinct({ delegateId: delegations.delegateId })
    .from(delegations)
    .where(
      and(
        eq(delegations.delegatorId, delegatorId),
        isNull(delegations.revokedAt),
        lte(delegations.fromDate, onDate),
        gte(delegations.toDate, onDate),
        sql`${delegations.scope} in (${scope}, 'all')`,
      ),
    )
    .orderBy(asc(delegations.delegateId));
  return rows.map((r) => r.delegateId);
}

/** The reverse coverage read — which delegators `delegateId` covers
 *  under `scope` today (`'all'`-scope rows count like the forward
 *  read). §7.3's inbox axis 2 enumerates a delegate's covered
 *  delegators; the decide path itself still evaluates the forward
 *  read against the task's assignee. */
export async function listDelegatorsCoveredBy(
  tx: BusinessTx,
  delegateId: string,
  scope: Exclude<DelegationScope, "all">,
  onDate: string,
): Promise<string[]> {
  const rows = await tx
    .selectDistinct({ delegatorId: delegations.delegatorId })
    .from(delegations)
    .where(
      and(
        eq(delegations.delegateId, delegateId),
        isNull(delegations.revokedAt),
        lte(delegations.fromDate, onDate),
        gte(delegations.toDate, onDate),
        sql`${delegations.scope} in (${scope}, 'all')`,
      ),
    )
    .orderBy(asc(delegations.delegatorId));
  return rows.map((r) => r.delegatorId);
}

export interface InsertDelegationInput {
  delegatorId: string;
  delegateId: string;
  scope: DelegationScope;
  fromDate: string;
  toDate: string;
  actorId: string;

  createdBy?: string | null | undefined;
}

export async function insertDelegation(
  tx: BusinessTx,
  tenantId: string,
  input: InsertDelegationInput,
): Promise<DelegationRow> {
  const rows = await tx
    .insert(delegations)
    .values({ tenantId, ...input })
    .returning();
  return rows[0]!;
}

export async function revokeDelegation(
  tx: BusinessTx,
  id: string,
  at: Date,
  actorId?: string,
): Promise<DelegationRow | undefined> {
  const rows = await tx
    .update(delegations)
    .set({
      rowversion: sql`${delegations.rowversion} + 1`,
      revokedAt: at,
      ...(actorId === undefined ? {} : { updatedBy: actorId }),
      updatedAt: at,
    })
    .where(eq(delegations.id, id))
    .returning();
  return rows[0];
}
