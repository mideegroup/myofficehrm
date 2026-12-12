import { Inject, Injectable } from "@nestjs/common";

import type { AuditEntryInput } from "../../shared/audit/audit-writer.js";
import { AuditWriter } from "../../shared/audit/audit-writer.js";
import {
  permissionDenied,
  validationFailed,
} from "../../shared/auth/errors.js";
import type { AuthPrincipal } from "../../shared/auth/principal.js";
import {
  ScopeResolver,
  scopeCovers,
  scopeCoversAny,
  scopeGroupRead,
  scopeGroupWrite,
  type EmployeeScope,
} from "../../shared/auth/scope-resolver.js";
import type { BusinessTx } from "../../shared/db/tenant-executor.js";
import {
  qualificationTypeCatalogOps,
  resolveCatalogRow,
  skillCatalogOps,
} from "../../shared/catalog/catalog-resolve.js";
import { CatalogRepository } from "../../shared/catalog/catalog.repository.js";
import { DocumentRepository } from "../../shared/documents/document.repository.js";
import { EmployeeRepository } from "../../shared/employee/employee.repository.js";
import {
  EmployeeRowsetRepository,
  type DelegationRow,
  type DelegationScope,
  type EmergencyContactRow,
  type EmployeeDependantRow,
  type EmployeeNoteRow,
  type EmployeeQualificationWithType,
  type EmployeeSkillWithName,
} from "../../shared/employee/rowset.repository.js";
import { isUniqueViolation } from "../../shared/org/org.repository.js";
import { TenantContext } from "../../shared/tenancy/tenant-context.js";
import type {
  ContactBody,
  ContactPatchBody,
  DelegationBody,
  DependantBody,
  DependantPatchBody,
  NoteBody,
  NotePatchBody,
  QualificationBody,
  QualificationPatchBody,
  SkillBody,
  SkillPatchBody,
} from "./rowset.dto.js";
import {
  contactPrimaryConflict,
  delegationOverlap,
  rowsetNotFound,
  skillAlreadyHeld,
} from "./rowset.errors.js";
import {
  employeeInvalidTransition,
  employeeNotFound,
  employeeNotLinked,
} from "./employee.errors.js";

/**
 * The employee-core §6 row set (P2-T8) — notes, emergency contacts,
 * dependants, skills, qualifications, delegations. Every method rides
 * the SHARED gate set, not per-entity copies:
 *
 *   read  — the parent's row must be in the caller's resolved set
 *           (`employee:read`/`team:read` covering, or the §8.3 self
 *           axis). EmployeeNote adds the `notes` group: the whole
 *           sub-resource denies without `notes:read` covering THE ROW
 *           (a readable row never 403s for a field — the notes
 *           resource is simply group-gated entirely, the `addresses`
 *           precedent). Self never reads notes (§8.3's matrix).
 *   write — `employee:write` covering the row (+ `notes:write` for
 *           notes). §10 carves ONE self-write exception (P2-T11): a
 *           linked employee's OWN contacts/dependants ride the `*Own`
 *           methods' `assertSelfWritable` gate — every other entity
 *           stays holder-only; grouped self-edits are the Phase-3
 *           approval-gated PATCH.
 *
 *   Delegation is coverage, never a grant: creation is the delegator
 *   (self-service) or an `employee:write` admin; resolution is the
 *   date-driven lookup approver resolution consumes; `revoked_at`
 *   marks revocation — expired/revoked rows simply never resolve.
 */
export interface EmployeeNoteDto {
  id: string;
  employeeId: string;
  authorId: string;
  /** `null` on write responses when the caller lacks `notes:read`
   *  covering the row — a write grant may mutate the note without
   *  earning its text back (the read endpoint denies the same body). */
  body: string | null;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
}
export interface EmergencyContactDto {
  id: string;
  employeeId: string;
  name: string;
  relationship: string;
  phone: string;
  altPhone: string | null;
  email: string | null;
  isPrimary: boolean;
  createdAt: string;
  updatedAt: string;
}
export interface EmployeeDependantDto {
  id: string;
  employeeId: string;
  name: string;
  relationship: string;
  dateOfBirth: string;
  coversFrom: string | null;
  coversTo: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface EmployeeSkillDto {
  id: string;
  employeeId: string;
  skillId: string;
  /** Catalog display name — joined from `skills` (never filtered on
   *  `is_default` — suggestion visibility only, not display truth). */
  name: string;
  level: string;
  yearsOfExperience: number | null;
  createdAt: string;
  updatedAt: string;
}
export interface EmployeeQualificationDto {
  id: string;
  employeeId: string;
  qualificationTypeId: string;
  /** The type CLASS display name — "BSc"; `title` is the specific
   *  attainment ("Computer Science"). */
  type: string;
  title: string;
  institution: string | null;
  field: string | null;
  completedAt: string | null;
  expiryDate: string | null;
  attachmentFileObjectId: string | null;
  createdAt: string;
  updatedAt: string;
}
export interface DelegationDto {
  id: string;
  delegatorId: string;
  delegateId: string;
  scope: string;
  fromDate: string;
  toDate: string;
  actorId: string;
  revokedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface RowsetRequestMeta {
  ip?: string;
  userAgent?: string;
  requestId: string;
}

const toNoteDto = (r: EmployeeNoteRow): EmployeeNoteDto => ({
  id: r.id,
  employeeId: r.employeeId,
  authorId: r.authorId,
  body: r.body,
  pinned: r.pinned,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});
const toContactDto = (r: EmergencyContactRow): EmergencyContactDto => ({
  id: r.id,
  employeeId: r.employeeId,
  name: r.name,
  relationship: r.relationship,
  phone: r.phone,
  altPhone: r.altPhone,
  email: r.email,
  isPrimary: r.isPrimary,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});
const toDependantDto = (r: EmployeeDependantRow): EmployeeDependantDto => ({
  id: r.id,
  employeeId: r.employeeId,
  name: r.name,
  relationship: r.relationship,
  dateOfBirth: r.dateOfBirth,
  coversFrom: r.coversFrom,
  coversTo: r.coversTo,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});
const toSkillDto = (r: EmployeeSkillWithName): EmployeeSkillDto => ({
  id: r.row.id,
  employeeId: r.row.employeeId,
  skillId: r.row.skillId,
  name: r.skillName,
  level: r.row.level,
  yearsOfExperience:
    r.row.yearsOfExperience === null ? null : Number(r.row.yearsOfExperience),
  createdAt: r.row.createdAt.toISOString(),
  updatedAt: r.row.updatedAt.toISOString(),
});
const toQualificationDto = (
  r: EmployeeQualificationWithType,
): EmployeeQualificationDto => ({
  id: r.row.id,
  employeeId: r.row.employeeId,
  qualificationTypeId: r.row.qualificationTypeId,
  type: r.typeName,
  title: r.row.title,
  institution: r.row.institution,
  field: r.row.field,
  completedAt: r.row.completedAt,
  expiryDate: r.row.expiryDate,
  attachmentFileObjectId: r.row.attachmentFileObjectId,
  createdAt: r.row.createdAt.toISOString(),
  updatedAt: r.row.updatedAt.toISOString(),
});
const toDelegationDto = (r: DelegationRow): DelegationDto => ({
  id: r.id,
  delegatorId: r.delegatorId,
  delegateId: r.delegateId,
  scope: r.scope,
  fromDate: r.fromDate,
  toDate: r.toDate,
  actorId: r.actorId,
  revokedAt: r.revokedAt?.toISOString() ?? null,
  createdAt: r.createdAt.toISOString(),
  updatedAt: r.updatedAt.toISOString(),
});

@Injectable()
export class RowsetService {
  constructor(
    @Inject(EmployeeRowsetRepository)
    private readonly repo: EmployeeRowsetRepository,
    @Inject(EmployeeRepository)
    private readonly employeeRepo: EmployeeRepository,
    @Inject(CatalogRepository)
    private readonly catalogRepo: CatalogRepository,
    @Inject(DocumentRepository)
    private readonly documents: DocumentRepository,
    @Inject(ScopeResolver) private readonly scope: ScopeResolver,
    @Inject(AuditWriter) private readonly audit: AuditWriter,
    @Inject(TenantContext) private readonly context: TenantContext,
  ) {}

  private tenantId(): string {
    return this.context.require().tenantId;
  }

  private auditEntry(
    action: string,
    entityType: string,
    entityId: string,
    actor: AuthPrincipal,
    meta: RowsetRequestMeta,
    extra?: Partial<AuditEntryInput>,
  ): AuditEntryInput {
    return {
      action,
      actorType: "user",
      actorId: actor.userId,
      entityType,
      entityId,
      ...meta,
      ...extra,
    };
  }

  private static readonly READ_KEYS = ["employee:read", "team:read"];

  /** The parent employee must exist AND sit inside the caller's
   *  resolved read set (a readable-row rule — out-of-scope = 404). */
  private async assertRowReadable(
    tx: BusinessTx,
    actor: AuthPrincipal,
    employeeId: string,
  ): Promise<EmployeeScope> {
    const employee = await this.employeeRepo.findEmployeeById(tx, employeeId);
    if (employee === undefined) throw employeeNotFound("Employee");
    const scope = await this.scope.resolve(tx, actor);
    if (
      !scopeCoversAny(scope, employeeId, RowsetService.READ_KEYS) &&
      employeeId !== scope.ownEmployeeId
    ) {
      throw employeeNotFound("Employee");
    }
    return scope;
  }

  /** Write gate — `employee:write` covering the row (404 posture). */
  private async assertRowWritable(
    tx: BusinessTx,
    actor: AuthPrincipal,
    employeeId: string,
  ): Promise<EmployeeScope> {
    const employee = await this.employeeRepo.findEmployeeById(
      tx,
      employeeId,
      true,
    );
    if (employee === undefined) throw employeeNotFound("Employee");
    const scope = await this.scope.resolve(tx, actor);
    if (!scopeCovers(scope, employeeId, "employee:write")) {
      throw employeeNotFound("Employee");
    }
    if (employee.purgedAt !== null) {
      throw employeeInvalidTransition("Employee", "update", "purged");
    }
    return scope;
  }

  /** §10's self-write axis (P2-T11) — the actor's OWN linked employee
   *  row, `employee:write` never consulted: the §8.3 self column is
   *  the authorization for own contacts/dependants. Resolves to the
   *  own employee id under the same lock + purged check as the
   *  holder-side gate; entities outside the §10 carve-out (notes,
   *  skills, qualifications, delegations, addresses) keep denying. */
  private async assertSelfWritable(
    tx: BusinessTx,
    actor: AuthPrincipal,
  ): Promise<string> {
    const scope = await this.scope.resolve(tx, actor);
    const employeeId = scope.ownEmployeeId;
    if (employeeId === undefined) throw employeeNotLinked();
    const employee = await this.employeeRepo.findEmployeeById(
      tx,
      employeeId,
      true,
    );
    if (employee === undefined) throw employeeNotFound("Employee");
    // Re-verify the §2.1 link UNDER the row lock — an unlink landing
    // between `scope.resolve` and the lock leaves `ownEmployeeId`
    // pointing at a row the caller no longer owns. The FOR UPDATE
    // read sees the latest committed userId (EvalPlanQual), so this
    // check is serialized against the unlink itself; a former owner
    // denies, never writes.
    if (employee.userId !== actor.userId) throw employeeNotLinked();
    if (employee.purgedAt !== null) {
      throw employeeInvalidTransition("Employee", "update", "purged");
    }
    return employeeId;
  }

  /** A qualification attachment must name a real FileObject — a bogus
   *  id otherwise surfaces as a raw 23503 on the insert. `null` clears
   *  the attachment (unchecked); the file's pipeline state
   *  (`scanning`/`quarantined`) is NOT gated — an attachment ref is a
   *  link, not a serve (recorded decision). */
  private async assertAttachmentExists(
    tx: BusinessTx,
    fileObjectId: string,
  ): Promise<void> {
    const file = await this.documents.findFileObjectById(tx, fileObjectId);
    if (file === undefined) {
      throw validationFailed([
        {
          path: "attachmentFileObjectId",
          message: "the attachment must name an existing file object",
        },
      ]);
    }
  }

  // ── EmployeeNote — the `notes` field group (whole-resource) ──────

  /** The row must be readable AND a `notes:read` grant must cover it —
   *  the §8.3 self column carries no notes cell, so this is key-only. */
  private assertNotesReadable(scope: EmployeeScope, employeeId: string): void {
    if (!scopeGroupRead(scope, "notes", employeeId)) {
      throw permissionDenied(["notes:read"]);
    }
  }

  async listNotes(
    employeeId: string,
    actor: AuthPrincipal,
    meta: RowsetRequestMeta,
  ) {
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      const scope = await this.assertRowReadable(tx, actor, employeeId);
      this.assertNotesReadable(scope, employeeId);
      const rows = await this.repo.listEmployeeNotes(tx, employeeId);
      // `07` §4 — restricted-group reads are audited.
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          "employee.notes.read",
          "employeeNote",
          employeeId,
          actor,
          meta,
          { newValues: { ids: rows.map((r) => r.id), count: rows.length } },
        ),
      );
      return { items: rows.map(toNoteDto) };
    });
  }

  async getNote(
    employeeId: string,
    noteId: string,
    actor: AuthPrincipal,
    meta: RowsetRequestMeta,
  ) {
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      const scope = await this.assertRowReadable(tx, actor, employeeId);
      this.assertNotesReadable(scope, employeeId);
      const row = await this.repo.findEmployeeNoteById(tx, noteId);
      if (row === undefined || row.employeeId !== employeeId) {
        throw rowsetNotFound("EmployeeNote");
      }
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          "employee.notes.read",
          "employeeNote",
          noteId,
          actor,
          meta,
          { newValues: { employeeId } },
        ),
      );
      return { item: toNoteDto(row) };
    });
  }

  async createNote(
    employeeId: string,
    body: NoteBody,
    actor: AuthPrincipal,
    meta: RowsetRequestMeta,
  ) {
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      const scope = await this.assertRowWritable(tx, actor, employeeId);
      if (!scopeGroupWrite(scope, "notes", employeeId)) {
        throw permissionDenied(["notes:write"]);
      }
      const row = await this.repo.insertEmployeeNote(tx, {
        createdBy: actor.userId,
        employeeId,
        authorId: actor.userId,
        body: body.body,
        ...(body.pinned === undefined ? {} : { pinned: body.pinned }),
      });
      // The body never lands in the audit payload — `notes` content is
      // restricted data; the audit records the event, the table holds
      // the text (`notebody` is already a redaction deny-key).
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          "employee.note.created",
          "employeeNote",
          row.id,
          actor,
          meta,
          { newValues: { employeeId, pinned: row.pinned } },
        ),
      );
      return { item: toNoteDto(row) };
    });
  }

  async updateNote(
    employeeId: string,
    noteId: string,
    patch: NotePatchBody,
    actor: AuthPrincipal,
    meta: RowsetRequestMeta,
  ) {
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      const scope = await this.assertRowWritable(tx, actor, employeeId);
      if (!scopeGroupWrite(scope, "notes", employeeId)) {
        throw permissionDenied(["notes:write"]);
      }
      const existing = await this.repo.findEmployeeNoteById(tx, noteId, true);
      if (existing === undefined || existing.employeeId !== employeeId) {
        throw rowsetNotFound("EmployeeNote");
      }
      const row = await this.repo.updateEmployeeNote(tx, noteId, {
        ...patch,
        updatedBy: actor.userId,
      });
      if (row === undefined) throw rowsetNotFound("EmployeeNote");
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          "employee.note.updated",
          "employeeNote",
          noteId,
          actor,
          meta,
          { changedFields: Object.keys(patch) },
        ),
      );
      // The response never leaks the body past a notes-read gate: a
      // `notes:write`-only caller (no `notes:read` covering the row)
      // gets the mutation echoed back with the text withheld — write
      // ≠ read is the §8.2 field-group rule the read endpoint already
      // enforces on the same rows.
      const dto = toNoteDto(row);
      if (!scopeGroupRead(scope, "notes", employeeId)) {
        return { item: { ...dto, body: null } };
      }
      return { item: dto };
    });
  }

  async deleteNote(
    employeeId: string,
    noteId: string,
    actor: AuthPrincipal,
    meta: RowsetRequestMeta,
  ) {
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      const scope = await this.assertRowWritable(tx, actor, employeeId);
      if (!scopeGroupWrite(scope, "notes", employeeId)) {
        throw permissionDenied(["notes:write"]);
      }
      const existing = await this.repo.findEmployeeNoteById(tx, noteId, true);
      if (existing === undefined || existing.employeeId !== employeeId) {
        throw rowsetNotFound("EmployeeNote");
      }
      await this.repo.deleteEmployeeNote(tx, noteId);
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          "employee.note.deleted",
          "employeeNote",
          noteId,
          actor,
          meta,
          { previousValues: { employeeId } },
        ),
      );
      return { item: { deleted: true } };
    });
  }

  // ── EmergencyContact ─────────────────────────────────────────────
  //
  // §6's single-primary invariant is the partial unique index — a
  // second `is_primary` insert/promotion violates it; the conflict
  // surfaces as 409 (same family as employeeNumberTaken).

  async listContacts(employeeId: string, actor: AuthPrincipal) {
    return this.repo.withTx(async (tx) => {
      await this.assertRowReadable(tx, actor, employeeId);
      const rows = await this.repo.listEmergencyContacts(tx, employeeId);
      return { items: rows.map(toContactDto) };
    });
  }

  async getContact(
    employeeId: string,
    contactId: string,
    actor: AuthPrincipal,
  ) {
    return this.repo.withTx(async (tx) => {
      await this.assertRowReadable(tx, actor, employeeId);
      const row = await this.repo.findEmergencyContactById(tx, contactId);
      if (row === undefined || row.employeeId !== employeeId) {
        throw rowsetNotFound("EmergencyContact");
      }
      return { item: toContactDto(row) };
    });
  }

  private async insertContactRow(
    tx: BusinessTx,
    employeeId: string,
    body: ContactBody,
    actor: AuthPrincipal,
    meta: RowsetRequestMeta,
    idempotencyKey?: string,
  ): Promise<EmergencyContactRow> {
    let row;
    // §13 §5 replay — check BEFORE the insert: a unique violation
    // aborts the whole tx in PostgreSQL, so a post-failure lookup
    // inside it can never run. The keyed path rides the caller's
    // employee-row lock (`assertSelfWritable` takes it FOR UPDATE),
    // which serializes same-employee creates — check-first is
    // race-free there. A hit answers the first mint's row and writes
    // no second audit entry — the first mint's is the one true event.
    if (idempotencyKey !== undefined) {
      const replayed = await this.repo.findEmergencyContactByIdempotencyKey(
        tx,
        employeeId,
        idempotencyKey,
      );
      if (replayed !== undefined) return replayed;
    }
    try {
      row = await this.repo.insertEmergencyContact(tx, {
        createdBy: actor.userId,
        employeeId,
        ...body,
        idempotencyKey: idempotencyKey ?? null,
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw contactPrimaryConflict();
      throw error;
    }
    await this.audit.append(
      tx,
      this.tenantId(),
      this.auditEntry(
        "employee.contact.created",
        "emergencyContact",
        row.id,
        actor,
        meta,
        { newValues: { employeeId, ...body } },
      ),
    );
    return row;
  }

  private async updateContactRow(
    tx: BusinessTx,
    employeeId: string,
    contactId: string,
    patch: ContactPatchBody,
    actor: AuthPrincipal,
    meta: RowsetRequestMeta,
  ): Promise<EmergencyContactRow> {
    const existing = await this.repo.findEmergencyContactById(
      tx,
      contactId,
      true,
    );
    if (existing === undefined || existing.employeeId !== employeeId) {
      throw rowsetNotFound("EmergencyContact");
    }
    let row;
    try {
      row = await this.repo.updateEmergencyContact(tx, contactId, {
        ...patch,
        updatedBy: actor.userId,
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw contactPrimaryConflict();
      throw error;
    }
    if (row === undefined) throw rowsetNotFound("EmergencyContact");
    await this.audit.append(
      tx,
      this.tenantId(),
      this.auditEntry(
        "employee.contact.updated",
        "emergencyContact",
        contactId,
        actor,
        meta,
        { changedFields: Object.keys(patch) },
      ),
    );
    return row;
  }

  private async deleteContactRow(
    tx: BusinessTx,
    employeeId: string,
    contactId: string,
    actor: AuthPrincipal,
    meta: RowsetRequestMeta,
  ): Promise<void> {
    const existing = await this.repo.findEmergencyContactById(
      tx,
      contactId,
      true,
    );
    if (existing === undefined || existing.employeeId !== employeeId) {
      throw rowsetNotFound("EmergencyContact");
    }
    await this.repo.deleteEmergencyContact(tx, contactId);
    await this.audit.append(
      tx,
      this.tenantId(),
      this.auditEntry(
        "employee.contact.deleted",
        "emergencyContact",
        contactId,
        actor,
        meta,
        { previousValues: { employeeId } },
      ),
    );
  }

  async createContact(
    employeeId: string,
    body: ContactBody,
    actor: AuthPrincipal,
    meta: RowsetRequestMeta,
  ) {
    return this.repo.withTx(async (tx) => {
      await this.assertRowWritable(tx, actor, employeeId);
      return {
        item: toContactDto(
          await this.insertContactRow(tx, employeeId, body, actor, meta),
        ),
      };
    });
  }

  async updateContact(
    employeeId: string,
    contactId: string,
    patch: ContactPatchBody,
    actor: AuthPrincipal,
    meta: RowsetRequestMeta,
  ) {
    return this.repo.withTx(async (tx) => {
      await this.assertRowWritable(tx, actor, employeeId);
      return {
        item: toContactDto(
          await this.updateContactRow(
            tx,
            employeeId,
            contactId,
            patch,
            actor,
            meta,
          ),
        ),
      };
    });
  }

  async deleteContact(
    employeeId: string,
    contactId: string,
    actor: AuthPrincipal,
    meta: RowsetRequestMeta,
  ) {
    return this.repo.withTx(async (tx) => {
      await this.assertRowWritable(tx, actor, employeeId);
      await this.deleteContactRow(tx, employeeId, contactId, actor, meta);
      return { item: { deleted: true } };
    });
  }

  // ── §10's self-write axis (P2-T11) — the ESS `me` contact/dependant
  //    rows. `assertSelfWritable` IS the gate: the actor's own linked
  //    employee, locked + live. The write itself is the shared impl —
  //    holder and self write identically, the authorization differs.

  async listOwnContacts(actor: AuthPrincipal) {
    return this.repo.withTx(async (tx) => {
      const scope = await this.scope.resolve(tx, actor);
      const employeeId = scope.ownEmployeeId;
      if (employeeId === undefined) throw employeeNotLinked();
      const rows = await this.repo.listEmergencyContacts(tx, employeeId);
      return { items: rows.map(toContactDto) };
    });
  }

  async createOwnContact(
    body: ContactBody,
    actor: AuthPrincipal,
    meta: RowsetRequestMeta,
    idempotencyKey?: string,
  ) {
    return this.repo.withTx(async (tx) => {
      const employeeId = await this.assertSelfWritable(tx, actor);
      return {
        item: toContactDto(
          await this.insertContactRow(
            tx,
            employeeId,
            body,
            actor,
            meta,
            idempotencyKey,
          ),
        ),
      };
    });
  }

  async updateOwnContact(
    contactId: string,
    patch: ContactPatchBody,
    actor: AuthPrincipal,
    meta: RowsetRequestMeta,
  ) {
    return this.repo.withTx(async (tx) => {
      const employeeId = await this.assertSelfWritable(tx, actor);
      return {
        item: toContactDto(
          await this.updateContactRow(
            tx,
            employeeId,
            contactId,
            patch,
            actor,
            meta,
          ),
        ),
      };
    });
  }

  async deleteOwnContact(
    contactId: string,
    actor: AuthPrincipal,
    meta: RowsetRequestMeta,
  ) {
    return this.repo.withTx(async (tx) => {
      const employeeId = await this.assertSelfWritable(tx, actor);
      await this.deleteContactRow(tx, employeeId, contactId, actor, meta);
      return { item: { deleted: true } };
    });
  }

  // ── EmployeeDependent ────────────────────────────────────────────

  async listDependants(employeeId: string, actor: AuthPrincipal) {
    return this.repo.withTx(async (tx) => {
      await this.assertRowReadable(tx, actor, employeeId);
      const rows = await this.repo.listEmployeeDependants(tx, employeeId);
      return { items: rows.map(toDependantDto) };
    });
  }

  async getDependant(
    employeeId: string,
    dependantId: string,
    actor: AuthPrincipal,
  ) {
    return this.repo.withTx(async (tx) => {
      await this.assertRowReadable(tx, actor, employeeId);
      const row = await this.repo.findEmployeeDependantById(tx, dependantId);
      if (row === undefined || row.employeeId !== employeeId) {
        throw rowsetNotFound("EmployeeDependant");
      }
      return { item: toDependantDto(row) };
    });
  }

  private async insertDependantRow(
    tx: BusinessTx,
    employeeId: string,
    body: DependantBody,
    actor: AuthPrincipal,
    meta: RowsetRequestMeta,
    idempotencyKey?: string,
  ): Promise<EmployeeDependantRow> {
    // §13 §5 replay — same shape as the contact twin: check BEFORE
    // the insert (a unique violation aborts the tx, so a post-failure
    // lookup can't run); the caller's employee-row lock serializes
    // same-employee creates.
    if (idempotencyKey !== undefined) {
      const replayed = await this.repo.findEmployeeDependantByIdempotencyKey(
        tx,
        employeeId,
        idempotencyKey,
      );
      if (replayed !== undefined) return replayed;
    }
    const row = await this.repo.insertEmployeeDependant(tx, {
      createdBy: actor.userId,
      employeeId,
      ...body,
      idempotencyKey: idempotencyKey ?? null,
    });
    await this.audit.append(
      tx,
      this.tenantId(),
      this.auditEntry(
        "employee.dependant.created",
        "employeeDependant",
        row.id,
        actor,
        meta,
        { newValues: { employeeId, ...body } },
      ),
    );
    return row;
  }

  private async updateDependantRow(
    tx: BusinessTx,
    employeeId: string,
    dependantId: string,
    patch: DependantPatchBody,
    actor: AuthPrincipal,
    meta: RowsetRequestMeta,
  ): Promise<EmployeeDependantRow> {
    const existing = await this.repo.findEmployeeDependantById(
      tx,
      dependantId,
      true,
    );
    if (existing === undefined || existing.employeeId !== employeeId) {
      throw rowsetNotFound("EmployeeDependant");
    }
    // §6 validity window — the patch's partial fields merge against
    // the stored row (`undefined` = keep, explicit `null` = clear);
    // the CHECK backs this up but the 422 is the honest envelope.
    const coversFrom =
      patch.coversFrom !== undefined ? patch.coversFrom : existing.coversFrom;
    const coversTo =
      patch.coversTo !== undefined ? patch.coversTo : existing.coversTo;
    if (coversFrom !== null && coversTo !== null && coversTo < coversFrom) {
      throw validationFailed([
        {
          path: "coversTo",
          message: "coversTo must be on or after coversFrom",
        },
      ]);
    }
    const row = await this.repo.updateEmployeeDependant(tx, dependantId, {
      ...patch,
      updatedBy: actor.userId,
    });
    if (row === undefined) throw rowsetNotFound("EmployeeDependant");
    await this.audit.append(
      tx,
      this.tenantId(),
      this.auditEntry(
        "employee.dependant.updated",
        "employeeDependant",
        dependantId,
        actor,
        meta,
        { changedFields: Object.keys(patch) },
      ),
    );
    return row;
  }

  private async deleteDependantRow(
    tx: BusinessTx,
    employeeId: string,
    dependantId: string,
    actor: AuthPrincipal,
    meta: RowsetRequestMeta,
  ): Promise<void> {
    const existing = await this.repo.findEmployeeDependantById(
      tx,
      dependantId,
      true,
    );
    if (existing === undefined || existing.employeeId !== employeeId) {
      throw rowsetNotFound("EmployeeDependant");
    }
    await this.repo.deleteEmployeeDependant(tx, dependantId);
    await this.audit.append(
      tx,
      this.tenantId(),
      this.auditEntry(
        "employee.dependant.deleted",
        "employeeDependant",
        dependantId,
        actor,
        meta,
        { previousValues: { employeeId } },
      ),
    );
  }

  async createDependant(
    employeeId: string,
    body: DependantBody,
    actor: AuthPrincipal,
    meta: RowsetRequestMeta,
  ) {
    return this.repo.withTx(async (tx) => {
      await this.assertRowWritable(tx, actor, employeeId);
      return {
        item: toDependantDto(
          await this.insertDependantRow(tx, employeeId, body, actor, meta),
        ),
      };
    });
  }

  async updateDependant(
    employeeId: string,
    dependantId: string,
    patch: DependantPatchBody,
    actor: AuthPrincipal,
    meta: RowsetRequestMeta,
  ) {
    return this.repo.withTx(async (tx) => {
      await this.assertRowWritable(tx, actor, employeeId);
      return {
        item: toDependantDto(
          await this.updateDependantRow(
            tx,
            employeeId,
            dependantId,
            patch,
            actor,
            meta,
          ),
        ),
      };
    });
  }

  async deleteDependant(
    employeeId: string,
    dependantId: string,
    actor: AuthPrincipal,
    meta: RowsetRequestMeta,
  ) {
    return this.repo.withTx(async (tx) => {
      await this.assertRowWritable(tx, actor, employeeId);
      await this.deleteDependantRow(tx, employeeId, dependantId, actor, meta);
      return { item: { deleted: true } };
    });
  }

  // ── §10 self axis — own dependants, same carve-out as contacts.

  async listOwnDependants(actor: AuthPrincipal) {
    return this.repo.withTx(async (tx) => {
      const scope = await this.scope.resolve(tx, actor);
      const employeeId = scope.ownEmployeeId;
      if (employeeId === undefined) throw employeeNotLinked();
      const rows = await this.repo.listEmployeeDependants(tx, employeeId);
      return { items: rows.map(toDependantDto) };
    });
  }

  async createOwnDependant(
    body: DependantBody,
    actor: AuthPrincipal,
    meta: RowsetRequestMeta,
    idempotencyKey?: string,
  ) {
    return this.repo.withTx(async (tx) => {
      const employeeId = await this.assertSelfWritable(tx, actor);
      return {
        item: toDependantDto(
          await this.insertDependantRow(
            tx,
            employeeId,
            body,
            actor,
            meta,
            idempotencyKey,
          ),
        ),
      };
    });
  }

  async updateOwnDependant(
    dependantId: string,
    patch: DependantPatchBody,
    actor: AuthPrincipal,
    meta: RowsetRequestMeta,
  ) {
    return this.repo.withTx(async (tx) => {
      const employeeId = await this.assertSelfWritable(tx, actor);
      return {
        item: toDependantDto(
          await this.updateDependantRow(
            tx,
            employeeId,
            dependantId,
            patch,
            actor,
            meta,
          ),
        ),
      };
    });
  }

  async deleteOwnDependant(
    dependantId: string,
    actor: AuthPrincipal,
    meta: RowsetRequestMeta,
  ) {
    return this.repo.withTx(async (tx) => {
      const employeeId = await this.assertSelfWritable(tx, actor);
      await this.deleteDependantRow(tx, employeeId, dependantId, actor, meta);
      return { item: { deleted: true } };
    });
  }

  // ── Skill ─────────────────────────────────────────────────────────

  async listSkills(employeeId: string, actor: AuthPrincipal) {
    return this.repo.withTx(async (tx) => {
      await this.assertRowReadable(tx, actor, employeeId);
      const rows = await this.repo.listEmployeeSkills(tx, employeeId);
      return { items: rows.map(toSkillDto) };
    });
  }

  async getSkill(employeeId: string, skillId: string, actor: AuthPrincipal) {
    return this.repo.withTx(async (tx) => {
      await this.assertRowReadable(tx, actor, employeeId);
      const row = await this.repo.findEmployeeSkillById(tx, skillId);
      if (row === undefined || row.row.employeeId !== employeeId) {
        throw rowsetNotFound("EmployeeSkill");
      }
      return { item: toSkillDto(row) };
    });
  }

  /**
   * §6 catalog reuse-on-write: the typed `name` resolves through the
   * shared helper — exact live match attaches (zero new rows), an
   * archived-merged match redirects one hop to its target, otherwise a
   * non-default catalog row is created (`created_by` = caller). The
   * `UNIQUE (employee, skill)` invariant makes a repeat attach a 409.
   */
  async createSkill(
    employeeId: string,
    body: SkillBody,
    actor: AuthPrincipal,
    meta: RowsetRequestMeta,
  ) {
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      await this.assertRowWritable(tx, actor, employeeId);
      const resolution = await resolveCatalogRow(
        tx,
        skillCatalogOps(this.catalogRepo),
        body.name,
        actor.userId,
      );
      const row = await this.repo
        .insertEmployeeSkill(tx, {
          createdBy: actor.userId,
          employeeId,
          skillId: resolution.row.id,
          level: body.level,
          ...(body.yearsOfExperience === undefined ||
          body.yearsOfExperience === null
            ? {}
            : { yearsOfExperience: String(body.yearsOfExperience) }),
        })
        .catch((error: unknown) => {
          if (isUniqueViolation(error)) throw skillAlreadyHeld();
          throw error;
        });
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          "employee.skill.created",
          "employeeSkill",
          row.id,
          actor,
          meta,
          {
            newValues: {
              employeeId,
              skillId: resolution.row.id,
              skillName: resolution.row.name,
              catalogResolution: resolution.kind,
              ...body,
            },
          },
        ),
      );
      const joined = await this.repo.findEmployeeSkillById(tx, row.id);
      return { item: toSkillDto(joined!) };
    });
  }

  async updateSkill(
    employeeId: string,
    skillId: string,
    patch: SkillPatchBody,
    actor: AuthPrincipal,
    meta: RowsetRequestMeta,
  ) {
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      await this.assertRowWritable(tx, actor, employeeId);
      const existing = await this.repo.findEmployeeSkillById(tx, skillId, true);
      if (existing === undefined || existing.row.employeeId !== employeeId) {
        throw rowsetNotFound("EmployeeSkill");
      }
      let nextSkillId: string | undefined;
      if (patch.name !== undefined) {
        const resolution = await resolveCatalogRow(
          tx,
          skillCatalogOps(this.catalogRepo),
          patch.name,
          actor.userId,
        );
        nextSkillId = resolution.row.id;
      }
      const row = await this.repo
        .updateEmployeeSkill(tx, skillId, {
          updatedBy: actor.userId,
          ...(nextSkillId === undefined ? {} : { skillId: nextSkillId }),
          ...(patch.level === undefined ? {} : { level: patch.level }),
          ...(patch.yearsOfExperience === undefined
            ? {}
            : {
                yearsOfExperience:
                  patch.yearsOfExperience === null
                    ? null
                    : String(patch.yearsOfExperience),
              }),
        })
        .catch((error: unknown) => {
          if (isUniqueViolation(error)) throw skillAlreadyHeld();
          throw error;
        });
      if (row === undefined) throw rowsetNotFound("EmployeeSkill");
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          "employee.skill.updated",
          "employeeSkill",
          skillId,
          actor,
          meta,
          { changedFields: Object.keys(patch) },
        ),
      );
      const joined = await this.repo.findEmployeeSkillById(tx, skillId);
      return { item: toSkillDto(joined!) };
    });
  }

  async deleteSkill(
    employeeId: string,
    skillId: string,
    actor: AuthPrincipal,
    meta: RowsetRequestMeta,
  ) {
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      await this.assertRowWritable(tx, actor, employeeId);
      const existing = await this.repo.findEmployeeSkillById(tx, skillId, true);
      if (existing === undefined || existing.row.employeeId !== employeeId) {
        throw rowsetNotFound("EmployeeSkill");
      }
      await this.repo.deleteEmployeeSkill(tx, skillId);
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          "employee.skill.deleted",
          "employeeSkill",
          skillId,
          actor,
          meta,
          { previousValues: { employeeId } },
        ),
      );
      return { item: { deleted: true } };
    });
  }

  // ── Qualification ─────────────────────────────────────────────────

  async listQualifications(employeeId: string, actor: AuthPrincipal) {
    return this.repo.withTx(async (tx) => {
      await this.assertRowReadable(tx, actor, employeeId);
      const rows = await this.repo.listEmployeeQualifications(tx, employeeId);
      return { items: rows.map(toQualificationDto) };
    });
  }

  async getQualification(
    employeeId: string,
    qualificationId: string,
    actor: AuthPrincipal,
  ) {
    return this.repo.withTx(async (tx) => {
      await this.assertRowReadable(tx, actor, employeeId);
      const row = await this.repo.findEmployeeQualificationById(
        tx,
        qualificationId,
      );
      if (row === undefined || row.row.employeeId !== employeeId) {
        throw rowsetNotFound("EmployeeQualification");
      }
      return { item: toQualificationDto(row) };
    });
  }

  async createQualification(
    employeeId: string,
    body: QualificationBody,
    actor: AuthPrincipal,
    meta: RowsetRequestMeta,
  ) {
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      await this.assertRowWritable(tx, actor, employeeId);
      const resolution = await resolveCatalogRow(
        tx,
        qualificationTypeCatalogOps(this.catalogRepo),
        body.type,
        actor.userId,
      );
      if (body.attachmentFileObjectId != null) {
        await this.assertAttachmentExists(tx, body.attachmentFileObjectId);
      }
      const row = await this.repo.insertEmployeeQualification(tx, {
        createdBy: actor.userId,
        employeeId,
        qualificationTypeId: resolution.row.id,
        title: body.title,
        ...(body.institution === undefined
          ? {}
          : { institution: body.institution }),
        ...(body.field === undefined ? {} : { field: body.field }),
        ...(body.completedAt === undefined
          ? {}
          : { completedAt: body.completedAt }),
        ...(body.expiryDate === undefined
          ? {}
          : { expiryDate: body.expiryDate }),
        ...(body.attachmentFileObjectId === undefined
          ? {}
          : { attachmentFileObjectId: body.attachmentFileObjectId }),
      });
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          "employee.qualification.created",
          "employeeQualification",
          row.id,
          actor,
          meta,
          { newValues: { employeeId, ...body } },
        ),
      );
      const joined = await this.repo.findEmployeeQualificationById(tx, row.id);
      return { item: toQualificationDto(joined!) };
    });
  }

  async updateQualification(
    employeeId: string,
    qualificationId: string,
    patch: QualificationPatchBody,
    actor: AuthPrincipal,
    meta: RowsetRequestMeta,
  ) {
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      await this.assertRowWritable(tx, actor, employeeId);
      const existing = await this.repo.findEmployeeQualificationById(
        tx,
        qualificationId,
        true,
      );
      if (existing === undefined || existing.row.employeeId !== employeeId) {
        throw rowsetNotFound("EmployeeQualification");
      }
      let nextTypeId: string | undefined;
      if (patch.type !== undefined) {
        const resolution = await resolveCatalogRow(
          tx,
          qualificationTypeCatalogOps(this.catalogRepo),
          patch.type,
          actor.userId,
        );
        nextTypeId = resolution.row.id;
      }
      if (patch.attachmentFileObjectId != null) {
        await this.assertAttachmentExists(tx, patch.attachmentFileObjectId);
      }
      const row = await this.repo.updateEmployeeQualification(
        tx,
        qualificationId,
        {
          updatedBy: actor.userId,
          ...(nextTypeId === undefined
            ? {}
            : { qualificationTypeId: nextTypeId }),
          ...(patch.title === undefined ? {} : { title: patch.title }),
          ...(patch.institution === undefined
            ? {}
            : { institution: patch.institution }),
          ...(patch.field === undefined ? {} : { field: patch.field }),
          ...(patch.completedAt === undefined
            ? {}
            : { completedAt: patch.completedAt }),
          ...(patch.expiryDate === undefined
            ? {}
            : { expiryDate: patch.expiryDate }),
          ...(patch.attachmentFileObjectId === undefined
            ? {}
            : { attachmentFileObjectId: patch.attachmentFileObjectId }),
        },
      );
      if (row === undefined) throw rowsetNotFound("EmployeeQualification");
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          "employee.qualification.updated",
          "employeeQualification",
          qualificationId,
          actor,
          meta,
          { changedFields: Object.keys(patch) },
        ),
      );
      const joined = await this.repo.findEmployeeQualificationById(
        tx,
        qualificationId,
      );
      return { item: toQualificationDto(joined!) };
    });
  }

  async deleteQualification(
    employeeId: string,
    qualificationId: string,
    actor: AuthPrincipal,
    meta: RowsetRequestMeta,
  ) {
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      await this.assertRowWritable(tx, actor, employeeId);
      const existing = await this.repo.findEmployeeQualificationById(
        tx,
        qualificationId,
        true,
      );
      if (existing === undefined || existing.row.employeeId !== employeeId) {
        throw rowsetNotFound("EmployeeQualification");
      }
      await this.repo.deleteEmployeeQualification(tx, qualificationId);
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          "employee.qualification.deleted",
          "employeeQualification",
          qualificationId,
          actor,
          meta,
          { previousValues: { employeeId } },
        ),
      );
      return { item: { deleted: true } };
    });
  }

  // ── Delegation — coverage, never a grant ──────────────────────────
  //
  // Who may create: the DELEGATOR self-service (delegatorId is the
  // actor's own linked employee) or an `employee:write` holder acting
  // for them (03 §6). Revoke follows the same gate. The delegate's own
  // actor identity still stamps every audited action — nothing here
  // touches user_roles/role_permissions/principal.permissions.

  async createDelegation(
    delegatorId: string,
    body: DelegationBody,
    actor: AuthPrincipal,
    meta: RowsetRequestMeta,
  ) {
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      const delegator = await this.employeeRepo.findEmployeeById(
        tx,
        delegatorId,
        true,
      );
      if (delegator === undefined) throw employeeNotFound("Employee");
      const scope = await this.scope.resolve(tx, actor);
      const selfService = delegatorId === scope.ownEmployeeId;
      if (!selfService && !scopeCovers(scope, delegatorId, "employee:write")) {
        throw permissionDenied(["employee:write"]);
      }
      // Coverage for a dead delegator is meaningless — the scope check
      // runs first (visibility before state disclosure, the
      // `assertRowWritable` discipline). §6's "active at creation"
      // covers the domain status too: a separated employee still
      // holds a live (unarchived) record but can't delegate — the
      // manager-liveness precedent reads "live" as `!== separated`.
      if (delegator.deletedAt !== null) {
        throw employeeInvalidTransition(
          "Employee",
          "create delegation",
          delegator.purgedAt !== null ? "purged" : "archived",
        );
      }
      if (delegator.status === "separated") {
        throw employeeInvalidTransition(
          "Employee",
          "create delegation",
          "separated",
        );
      }
      if (body.delegateId === delegatorId) {
        throw validationFailed([
          {
            path: "delegateId",
            message: "a delegation cannot name its own delegator",
          },
        ]);
      }
      const delegate = await this.employeeRepo.findEmployeeById(
        tx,
        body.delegateId,
      );
      if (delegate === undefined) throw employeeNotFound("Employee");
      // ...and never to a dead delegate — `resolveCoverage` returning
      // an archived/purged employee is an approver-resolution trap.
      // Separated delegates are the same trap with a live record.
      if (delegate.deletedAt !== null || delegate.status === "separated") {
        throw validationFailed([
          {
            path: "delegateId",
            message: "the delegate must be an active employee",
          },
        ]);
      }
      // §6 overlap rule — check-then-insert under the per-(delegator,
      // scope) advisory lock (same serialization discipline as the
      // manager-graph lock): concurrent coverage writes order here.
      await this.repo.acquireDelegationLock(tx, delegatorId, body.scope);
      const overlap = await this.repo.findOverlappingDelegation(tx, {
        delegatorId,
        scope: body.scope,
        fromDate: body.fromDate,
        toDate: body.toDate,
      });
      if (overlap !== undefined) throw delegationOverlap();
      const row = await this.repo.insertDelegation(tx, {
        createdBy: actor.userId,
        delegatorId,
        delegateId: body.delegateId,
        scope: body.scope,
        fromDate: body.fromDate,
        toDate: body.toDate,
        actorId: actor.userId,
      });
      // §9's audit attribution: the real actor is `actor_id`; the row
      // records WHO covers whom — never "the delegate gained a key".
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          "employee.delegation.created",
          "delegation",
          row.id,
          actor,
          meta,
          {
            newValues: {
              delegatorId,
              delegateId: body.delegateId,
              scope: body.scope,
              fromDate: body.fromDate,
              toDate: body.toDate,
            },
          },
        ),
      );
      return { item: toDelegationDto(row) };
    });
  }

  async listDelegations(delegatorId: string, actor: AuthPrincipal) {
    return this.repo.withTx(async (tx) => {
      const employee = await this.employeeRepo.findEmployeeById(
        tx,
        delegatorId,
      );
      if (employee === undefined) throw employeeNotFound("Employee");
      const scope = await this.scope.resolve(tx, actor);
      // The delegator sees their own coverage; otherwise the row rides
      // the parent's readable set (delegations aren't a field group).
      if (
        !scopeCoversAny(scope, delegatorId, RowsetService.READ_KEYS) &&
        delegatorId !== scope.ownEmployeeId
      ) {
        throw employeeNotFound("Employee");
      }
      const rows = await this.repo.listDelegationsByDelegator(tx, delegatorId);
      return { items: rows.map(toDelegationDto) };
    });
  }

  async getDelegation(id: string, actor: AuthPrincipal) {
    return this.repo.withTx(async (tx) => {
      const row = await this.repo.findDelegationById(tx, id);
      if (row === undefined) throw rowsetNotFound("Delegation");
      const scope = await this.scope.resolve(tx, actor);
      if (
        !scopeCoversAny(scope, row.delegatorId, RowsetService.READ_KEYS) &&
        row.delegatorId !== scope.ownEmployeeId &&
        row.delegateId !== scope.ownEmployeeId
      ) {
        throw rowsetNotFound("Delegation");
      }
      return { item: toDelegationDto(row) };
    });
  }

  async revokeDelegation(
    id: string,
    actor: AuthPrincipal,
    meta: RowsetRequestMeta,
  ) {
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      const row = await this.repo.findDelegationById(tx, id, true);
      if (row === undefined) throw rowsetNotFound("Delegation");
      const scope = await this.scope.resolve(tx, actor);
      const selfService = row.delegatorId === scope.ownEmployeeId;
      if (
        !selfService &&
        !scopeCovers(scope, row.delegatorId, "employee:write")
      ) {
        throw permissionDenied(["employee:write"]);
      }
      if (row.revokedAt !== null) {
        throw rowsetNotFound("Delegation");
      }
      const revoked = await this.repo.revokeDelegation(
        tx,
        id,
        new Date(),
        actor.userId,
      );
      if (revoked === undefined) throw rowsetNotFound("Delegation");
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          "employee.delegation.revoked",
          "delegation",
          id,
          actor,
          meta,
          {
            previousValues: {
              delegatorId: row.delegatorId,
              delegateId: row.delegateId,
              scope: row.scope,
              fromDate: row.fromDate,
              toDate: row.toDate,
            },
          },
        ),
      );
      return { item: toDelegationDto(revoked) };
    });
  }

  /**
   * The coverage lookup approver resolution consumes (`03` §9): who
   * acts-for `delegatorId` under `scope` today. Pure read — no
   * authorization surface (consumers are in-process callers); expired
   * and revoked rows never resolve.
   */
  async resolveCoverage(
    delegatorId: string,
    scope: Exclude<DelegationScope, "all">,
    onDate?: string,
  ): Promise<string[]> {
    const date = onDate ?? new Date().toISOString().slice(0, 10);
    return this.repo.withTx((tx) =>
      this.repo.resolveDelegationCoverage(tx, delegatorId, scope, date),
    );
  }
}
