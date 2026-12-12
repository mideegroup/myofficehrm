import { Inject, Injectable } from "@nestjs/common";

import {
  acquireDelegationLock,
  deleteEmergencyContact,
  deleteEmployeeDependant,
  deleteEmployeeNote,
  deleteEmployeeQualification,
  deleteEmployeeSkill,
  findDelegationById,
  findEmergencyContactById,
  findEmergencyContactByIdempotencyKey,
  findEmployeeDependantById,
  findEmployeeDependantByIdempotencyKey,
  findEmployeeNoteById,
  findEmployeeQualificationById,
  findEmployeeSkillById,
  findOverlappingDelegation,
  insertDelegation,
  insertEmergencyContact,
  insertEmployeeDependant,
  insertEmployeeNote,
  insertEmployeeQualification,
  insertEmployeeSkill,
  listDelegationsByDelegator,
  listDelegatorsCoveredBy,
  listEmergencyContacts,
  listEmployeeDependants,
  listEmployeeNotes,
  listEmployeeQualifications,
  listEmployeeSkills,
  resolveDelegationCoverage,
  revokeDelegation,
  updateEmergencyContact,
  updateEmployeeDependant,
  updateEmployeeNote,
  updateEmployeeQualification,
  updateEmployeeSkill,
  type BusinessTx,
  type DelegationRow,
  type DelegationScope,
  type EmergencyContactRow,
  type EmployeeDependantRow,
  type EmployeeNoteRow,
  type EmployeeQualificationRow,
  type EmployeeQualificationWithType,
  type EmployeeSkillRow,
  type EmployeeSkillWithName,
  type InsertDelegationInput,
  type InsertEmergencyContactInput,
  type InsertEmployeeDependantInput,
  type InsertEmployeeNoteInput,
  type InsertEmployeeQualificationInput,
  type InsertEmployeeSkillInput,
  type UpdateEmergencyContactPatch,
  type UpdateEmployeeDependantPatch,
  type UpdateEmployeeNotePatch,
  type UpdateEmployeeQualificationPatch,
  type UpdateEmployeeSkillPatch,
} from "@myofficehrm/db-business";

import { TENANT_EXECUTOR, type TenantExecutor } from "../db/tenant-executor.js";
import { TenantContext } from "../tenancy/tenant-context.js";

/**
 * Persistence seam for the employee-core §6 row set (P2-T8) — notes,
 * emergency contacts, dependants, skills, qualifications, delegations.
 * Same shape as `EmployeeRepository` (tx-parameterized methods; the
 * service composes through {@link withTx}); `hrm/` never touches
 * `@myofficehrm/db-business`.
 */
@Injectable()
export class EmployeeRowsetRepository {
  constructor(
    @Inject(TENANT_EXECUTOR) private readonly executor: TenantExecutor,
    @Inject(TenantContext) private readonly context: TenantContext,
  ) {}

  private tenantId(): string {
    return this.context.require().tenantId;
  }

  /** ONE tenant-scoped transaction — the service's unit of work. */
  withTx<T>(fn: (tx: BusinessTx) => Promise<T>): Promise<T> {
    return this.executor.withTenant(this.tenantId(), fn);
  }

  // ── EmployeeNote (`notes` group) ──────────────────────────────────

  listEmployeeNotes(tx: BusinessTx, employeeId: string) {
    return listEmployeeNotes(tx, employeeId);
  }
  findEmployeeNoteById(tx: BusinessTx, id: string, forUpdate = false) {
    return findEmployeeNoteById(tx, id, forUpdate);
  }
  insertEmployeeNote(tx: BusinessTx, input: InsertEmployeeNoteInput) {
    return insertEmployeeNote(tx, this.tenantId(), input);
  }
  updateEmployeeNote(
    tx: BusinessTx,
    id: string,
    patch: UpdateEmployeeNotePatch,
  ) {
    return updateEmployeeNote(tx, id, patch);
  }
  deleteEmployeeNote(tx: BusinessTx, id: string) {
    return deleteEmployeeNote(tx, id);
  }

  // ── EmergencyContact ─────────────────────────────────────────────

  listEmergencyContacts(tx: BusinessTx, employeeId: string) {
    return listEmergencyContacts(tx, employeeId);
  }
  findEmergencyContactById(tx: BusinessTx, id: string, forUpdate = false) {
    return findEmergencyContactById(tx, id, forUpdate);
  }
  findEmergencyContactByIdempotencyKey(
    tx: BusinessTx,
    employeeId: string,
    idempotencyKey: string,
  ) {
    return findEmergencyContactByIdempotencyKey(tx, employeeId, idempotencyKey);
  }
  insertEmergencyContact(tx: BusinessTx, input: InsertEmergencyContactInput) {
    return insertEmergencyContact(tx, this.tenantId(), input);
  }
  updateEmergencyContact(
    tx: BusinessTx,
    id: string,
    patch: UpdateEmergencyContactPatch,
  ) {
    return updateEmergencyContact(tx, id, patch);
  }
  deleteEmergencyContact(tx: BusinessTx, id: string) {
    return deleteEmergencyContact(tx, id);
  }

  // ── EmployeeDependent ────────────────────────────────────────────

  listEmployeeDependants(tx: BusinessTx, employeeId: string) {
    return listEmployeeDependants(tx, employeeId);
  }
  findEmployeeDependantById(tx: BusinessTx, id: string, forUpdate = false) {
    return findEmployeeDependantById(tx, id, forUpdate);
  }
  findEmployeeDependantByIdempotencyKey(
    tx: BusinessTx,
    employeeId: string,
    idempotencyKey: string,
  ) {
    return findEmployeeDependantByIdempotencyKey(
      tx,
      employeeId,
      idempotencyKey,
    );
  }
  insertEmployeeDependant(tx: BusinessTx, input: InsertEmployeeDependantInput) {
    return insertEmployeeDependant(tx, this.tenantId(), input);
  }
  updateEmployeeDependant(
    tx: BusinessTx,
    id: string,
    patch: UpdateEmployeeDependantPatch,
  ) {
    return updateEmployeeDependant(tx, id, patch);
  }
  deleteEmployeeDependant(tx: BusinessTx, id: string) {
    return deleteEmployeeDependant(tx, id);
  }

  // ── Skill ─────────────────────────────────────────────────────────

  listEmployeeSkills(tx: BusinessTx, employeeId: string) {
    return listEmployeeSkills(tx, employeeId);
  }
  findEmployeeSkillById(tx: BusinessTx, id: string, forUpdate = false) {
    return findEmployeeSkillById(tx, id, forUpdate);
  }
  insertEmployeeSkill(tx: BusinessTx, input: InsertEmployeeSkillInput) {
    return insertEmployeeSkill(tx, this.tenantId(), input);
  }
  updateEmployeeSkill(
    tx: BusinessTx,
    id: string,
    patch: UpdateEmployeeSkillPatch,
  ) {
    return updateEmployeeSkill(tx, id, patch);
  }
  deleteEmployeeSkill(tx: BusinessTx, id: string) {
    return deleteEmployeeSkill(tx, id);
  }

  // ── Qualification ─────────────────────────────────────────────────

  listEmployeeQualifications(tx: BusinessTx, employeeId: string) {
    return listEmployeeQualifications(tx, employeeId);
  }
  findEmployeeQualificationById(tx: BusinessTx, id: string, forUpdate = false) {
    return findEmployeeQualificationById(tx, id, forUpdate);
  }
  insertEmployeeQualification(
    tx: BusinessTx,
    input: InsertEmployeeQualificationInput,
  ) {
    return insertEmployeeQualification(tx, this.tenantId(), input);
  }
  updateEmployeeQualification(
    tx: BusinessTx,
    id: string,
    patch: UpdateEmployeeQualificationPatch,
  ) {
    return updateEmployeeQualification(tx, id, patch);
  }
  deleteEmployeeQualification(tx: BusinessTx, id: string) {
    return deleteEmployeeQualification(tx, id);
  }

  // ── Delegation (coverage, never a grant) ─────────────────────────

  /** Serializes coverage writes per (delegator, scope) — the overlap
   *  guard's check-then-insert needs one ordering point. */
  acquireDelegationLock(
    tx: BusinessTx,
    delegatorId: string,
    scope: DelegationScope,
  ) {
    return acquireDelegationLock(tx, delegatorId, scope);
  }
  listDelegationsByDelegator(tx: BusinessTx, delegatorId: string) {
    return listDelegationsByDelegator(tx, delegatorId);
  }
  findDelegationById(tx: BusinessTx, id: string, forUpdate = false) {
    return findDelegationById(tx, id, forUpdate);
  }
  findOverlappingDelegation(
    tx: BusinessTx,
    input: {
      delegatorId: string;
      scope: DelegationScope;
      fromDate: string;
      toDate: string;
      excludeId?: string | undefined;
    },
  ) {
    return findOverlappingDelegation(tx, input);
  }
  /** The coverage lookup approver resolution consumes — live,
   *  in-window delegations covering `scope` (or `all`) on `onDate`. */
  resolveDelegationCoverage(
    tx: BusinessTx,
    delegatorId: string,
    scope: Exclude<DelegationScope, "all">,
    onDate: string,
  ) {
    return resolveDelegationCoverage(tx, delegatorId, scope, onDate);
  }
  /** The reverse coverage read — delegators `delegateId` covers under
   *  `scope` today (§7.3's inbox axis 2). */
  listDelegatorsCoveredBy(
    tx: BusinessTx,
    delegateId: string,
    scope: Exclude<DelegationScope, "all">,
    onDate: string,
  ) {
    return listDelegatorsCoveredBy(tx, delegateId, scope, onDate);
  }
  insertDelegation(tx: BusinessTx, input: InsertDelegationInput) {
    return insertDelegation(tx, this.tenantId(), input);
  }
  revokeDelegation(tx: BusinessTx, id: string, at: Date, actorId?: string) {
    return revokeDelegation(tx, id, at, actorId);
  }
}

export {
  type DelegationRow,
  type DelegationScope,
  type EmergencyContactRow,
  type EmployeeDependantRow,
  type EmployeeNoteRow,
  type EmployeeQualificationRow,
  type EmployeeQualificationWithType,
  type EmployeeSkillRow,
  type EmployeeSkillWithName,
};
