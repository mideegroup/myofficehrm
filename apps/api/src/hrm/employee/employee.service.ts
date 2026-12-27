import { randomUUID } from "node:crypto";

import type { RowversionedView } from "@myofficehrm/contracts";
import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";

import type { AuditEntryInput } from "../../shared/audit/audit-writer.js";
import { AuditWriter } from "../../shared/audit/audit-writer.js";
import { AuthRepository } from "../../shared/auth/auth.repository.js";
import { AuthTokenService } from "../../shared/auth/auth.tokens.js";
import {
  permissionDenied,
  validationFailed,
} from "../../shared/auth/errors.js";
import type { AuthPrincipal } from "../../shared/auth/principal.js";
import { validateAddressWriteShape } from "./address-validation.js";
import type { SessionId, TenantId, UserId } from "@myofficehrm/types";
import {
  ScopeResolver,
  scopeCovers,
  scopeCoversAny,
  scopeGroupRead,
  scopeGroupWrite,
  scopeHoldsKey,
  scopeVisibleIds,
  type EmployeeScope,
} from "../../shared/auth/scope-resolver.js";
import type {
  RecordContext,
  RecordTypeDefinition,
} from "../../shared/concurrency/contract/index.js";
import {
  businessTxOf,
  principalOf,
  toRecordActor,
  withRecordTransaction,
} from "../../shared/concurrency/in-repo.js";
import { RecordLockService } from "../../shared/concurrency/record-lock.service.js";
import { RecordSaveService } from "../../shared/concurrency/record-save.service.js";
import { RecordTypeRegistry } from "../../shared/concurrency/record-type.registry.js";
import type { BusinessTx } from "../../shared/db/tenant-executor.js";
import type { EssDirectoryEntry } from "@myofficehrm/contracts";
import {
  EmployeeRepository,
  type AddressBody,
  type AddressRow,
  type AddressType,
  SYSTEM_PRINCIPAL_ID,
  type DirectoryEntryRow,
  type EmployeeRow,
  type EmployeeStatus,
  type EmploymentRow,
  type LifecycleEventRow,
  type LifecycleEventType,
  type UpdateEmployeePatch,
  type UpdateEmploymentPatch,
} from "../../shared/employee/employee.repository.js";
import {
  visibilityArchive,
  visibilityHardDelete,
  visibilityPurge,
  visibilityRestoreRows,
  visibilityUnpurge,
  type VisibilityDescriptor,
  type VisibilityEnv,
} from "../../shared/lifecycle/visibility-ops.js";
import {
  isUniqueViolation,
  OrgRepository,
  SEED_SYSADMIN_ROLE_KEY,
} from "../../shared/org/org.repository.js";
import { OutboxService } from "../../shared/outbox/outbox.service.js";
import { StudioEngineService } from "../../shared/studio/studio-engine.service.js";
import { SensitiveService } from "./sensitive.service.js";
import { TenantContext } from "../../shared/tenancy/tenant-context.js";
import type {
  AddressBodyInput,
  AddressDeleteBody,
  AddressPutBody,
  EmployeePatchBody,
  HistoricalEmploymentBody,
  HireBody,
  LifecycleEventBody,
  ListQuery,
  SelfProfilePatchBody,
} from "./employee.dto.js";
import { EMPLOYEE_RECORD_TYPE } from "./employee.record-type.js";
import {
  employeeAssignmentConflict,
  employeeCycle,
  employeeInactiveReference,
  employeeInvalidEvent,
  employeeInvalidTransition,
  employeeManagerSeparated,
  employeeNotFound,
  employeeNotLinked,
  employeeNumberTaken,
  employeePastPeriod,
  employeePurgeReasonRequired,
  employeeReferenced,
  employeeUserLinked,
} from "./employee.errors.js";

/**
 * The employee write path (P2-T6, employee-core §§2–4 + spec 03 §5/
 * §8/§10) — the service carries the spec invariants the schema cannot:
 *
 *  • §2.1 — employeeNumber normalize-compare uniqueness (never reused,
 *    not even a rehired same person), one ACTIVE employment per
 *    employee, denormalized mirrors updated same-tx (drift = defect).
 *
 *  • §3.2 — every lifecycle event does FOUR writes in ONE tx: state
 *    mutation + lifecycle_events row + outbox_events row + audit row.
 *    §3.3 — backdated events apply now but never clobber a
 *    newer-dated event's move of the same field (per-field
 *    latest-mover math against the applied log); future-dated events
 *    record pending (`applied_at` NULL — the P2-T9 sweep applies).
 *
 *  • §4.4 — managerId writes walk the upward chain in-tx under the
 *    manager advisory lock; cycles + >25 hops + self-assign reject.
 *
 *  • §10 two-layer — archive/purge/restore/unpurge/hard-delete ride
 *    the shared visibility engine's domain profile: they write ONLY
 *    `deletedAt`/`purgedAt`, never `status`; audit-only (no
 *    lifecycle_events row — administrative, not business history).
 *
 *  • §8.2 — the `identity` field group (dateOfBirth, personalEmail,
 *    Address) is omitted on reads without `identity:read`; writes
 *    without `identity:write` are 403.
 */

const MAX_MANAGER_HOPS = 25;

/** Business-date "today" — the tenant's business calendar is a later
 *  spec's problem; the write path uses the server's UTC date. */
function today(): string {
  return new Date().toISOString().slice(0, 10);
}

const iso = (d: Date | null | undefined): string | null =>
  d === null || d === undefined ? null : d.toISOString();

export type EmployeeDto = {
  id: string;
  employeeNumber: string | null;
  userId: string | null;
  legalEntityId: string | null;
  firstName: string;
  middleName: string | null;
  lastName: string;
  preferredName: string | null;
  workEmail: string | null;
  phone: string | null;
  status: string;
  departmentId: string | null;
  positionId: string | null;
  locationId: string | null;
  managerId: string | null;
  workScheduleId: string | null;
  holidayCalendarId: string | null;
  createdAt: string;
  updatedAt: string;
  createdBy: string | null;
  deletedAt: string | null;
  purgedAt: string | null;
  personalEmail?: string | null;
  dateOfBirth?: string | null;
  customFields?: Record<string, unknown>;
};

export interface EmploymentDto {
  id: string;
  employeeId: string;
  legalEntityId: string;
  employeeNumber: string;
  employmentType: string | null;
  employmentBasis: string | null;
  startDate: string;
  endDate: string | null;
  probationEndDate: string | null;
  confirmationDate: string | null;
  status: string;
  jobTitle: string | null;
  departmentId: string | null;
  positionId: string | null;
  gradeId: string | null;
  costCenterId: string | null;
  locationId: string | null;
  managerId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface LifecycleEventDto {
  id: string;
  employeeId: string;
  type: string;
  effectiveDate: string;
  payload: unknown;
  reason: string | null;
  actorId: string | null;
  appliedAt: string | null;
  createdAt: string;
}

export interface AddressDto {
  id: string;
  employeeId: string;
  type: string;
  line1: string;
  line2: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  country: string | null;
  createdAt: string;
  updatedAt: string;
}

/**
 * `GET /employees/:id` — the editable record: the projection a 409's
 * `current` and the PATCH response share. One `rowversion` covers the
 * employee and its addresses; `addresses` is present exactly when the
 * caller reads the `identity` group. Kept apart from {@link EmployeeDto},
 * which also feeds lists, audit payloads and the ESS profile.
 */
export interface EmployeeDetail extends EmployeeDto, RowversionedView {
  addresses?: { home: AddressDto | null; mailing: AddressDto | null };
}

/** A save's answer. A caller who may write the row but not read it gets
 *  `id` + `rowversion` only — a write is never a way to read. */
export type SavedEmployee = Pick<EmployeeDetail, "id" | "rowversion"> &
  Partial<EmployeeDetail>;

/** An address upsert that passed validation — `body` is what to store. */
interface PreparedAddress {
  type: AddressType;
  input: AddressBodyInput;
  body: AddressBody;
}

export interface EmployeeRequestMeta {
  ip?: string;
  userAgent?: string;
  requestId?: string;
}

function toEmploymentDto(row: EmploymentRow): EmploymentDto {
  return {
    id: row.id,
    employeeId: row.employeeId,
    legalEntityId: row.legalEntityId,
    employeeNumber: row.employeeNumber,
    employmentType: row.employmentType,
    employmentBasis: row.employmentBasis,
    startDate: row.startDate,
    endDate: row.endDate,
    probationEndDate: row.probationEndDate,
    confirmationDate: row.confirmationDate,
    status: row.status,
    jobTitle: row.jobTitle,
    departmentId: row.departmentId,
    positionId: row.positionId,
    gradeId: row.gradeId,
    costCenterId: row.costCenterId,
    locationId: row.locationId,
    managerId: row.managerId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * §3.2's promotion payload carries `changes.compensation` (the pending
 * apply's durable input) + `compensationRecordId` — compensation-group
 * data inside an event any row-readable principal can fetch. The
 * projection strips both unless the caller holds `compensation:read`
 * covering the row (§8.3 — a manager must not learn a report's raise
 * from the event log). The stored row is untouched; this is a DTO
 * projection only.
 */
function toEventDto(
  row: LifecycleEventRow,
  revealCompensation = false,
): LifecycleEventDto {
  let payload = row.payload;
  if (
    !revealCompensation &&
    payload !== null &&
    typeof payload === "object" &&
    !Array.isArray(payload)
  ) {
    const p = payload as Record<string, unknown>;
    const changes = p["changes"] as Record<string, unknown> | undefined;
    if (
      p["compensationRecordId"] !== undefined ||
      changes?.["compensation"] !== undefined
    ) {
      const prunedChanges = { ...(changes ?? {}) };
      delete prunedChanges["compensation"];
      const pruned: Record<string, unknown> = { ...p };
      delete pruned["compensationRecordId"];
      if (Object.keys(prunedChanges).length === 0) {
        delete pruned["changes"];
      } else {
        pruned["changes"] = prunedChanges;
      }
      payload = pruned;
    }
  }
  return {
    id: row.id,
    employeeId: row.employeeId,
    type: row.type,
    effectiveDate: row.effectiveDate,
    payload,
    reason: row.reason,
    actorId: row.actorId,
    appliedAt: iso(row.appliedAt),
    createdAt: row.createdAt.toISOString(),
  };
}

function toAddressDto(row: {
  id: string;
  employeeId: string;
  type: string;
  line1: string;
  line2: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  country: string | null;
  createdAt: Date;
  updatedAt: Date;
}): AddressDto {
  return {
    id: row.id,
    employeeId: row.employeeId,
    type: row.type,
    line1: row.line1,
    line2: row.line2,
    city: row.city,
    state: row.state,
    postalCode: row.postalCode,
    country: row.country,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** §3.4 — audit action and outbox type share the `employee.<verb>`
 *  namespace verbatim. */
const EVENT_VERB: Record<LifecycleEventType, string> = {
  hire: "hired",
  probation: "probation-set",
  confirmation: "confirmed",
  promotion: "promoted",
  transfer: "transferred",
  suspension: "suspended",
  reinstatement: "reinstated",
  resignation: "resigned",
  termination: "terminated",
  rehire: "rehired",
};

/** Fields an event type touches BEYOND `payload.changes` — the mover
 *  map's implied half. `$` binds to the event's employmentId (per-row
 *  granularity: a resignation's endDate on E1 doesn't fight E2). */
const IMPLIED_FIELDS: Record<LifecycleEventType, string[]> = {
  hire: [
    "$:status",
    "$:startDate",
    "$:endDate",
    "$:employeeNumber",
    "$:legalEntityId",
    "$:departmentId",
    "$:positionId",
    "$:locationId",
    "$:managerId",
    "$:jobTitle",
    "$:employmentType",
    "$:employmentBasis",
    "$:gradeId",
    "$:costCenterId",
    "$:probationEndDate",
    "$:employee-status",
    "employee:workScheduleId",
    "employee:holidayCalendarId",
  ],
  rehire: [
    "$:status",
    "$:startDate",
    "$:endDate",
    "$:employeeNumber",
    "$:legalEntityId",
    "$:departmentId",
    "$:positionId",
    "$:locationId",
    "$:managerId",
    "$:jobTitle",
    "$:employmentType",
    "$:employmentBasis",
    "$:gradeId",
    "$:costCenterId",
    "$:probationEndDate",
    "$:employee-status",
  ],
  probation: ["$:probationEndDate"],
  confirmation: ["$:confirmationDate"],
  promotion: [],
  transfer: [],
  suspension: ["$:employee-status"],
  reinstatement: ["$:employee-status"],
  resignation: ["$:endDate", "$:status", "$:employee-status"],
  termination: ["$:endDate", "$:status", "$:employee-status"],
};

interface EventPayloadShape {
  employmentId?: string;
  changes?: Record<string, unknown>;
}

/** The mover-map keys an applied event owns: implied + `changes`. */
function fieldsTouched(event: LifecycleEventRow): string[] {
  const payload = (event.payload ?? {}) as EventPayloadShape;
  const employmentId = payload.employmentId ?? "-";
  const keys = new Set<string>();
  for (const f of IMPLIED_FIELDS[event.type as LifecycleEventType] ?? []) {
    keys.add(f.replace("$", employmentId));
  }
  for (const k of Object.keys(payload.changes ?? {})) {
    keys.add(`${employmentId}:${k}`);
  }
  return [...keys];
}

@Injectable()
export class EmployeeService implements OnModuleInit {
  constructor(
    @Inject(EmployeeRepository) private readonly repo: EmployeeRepository,
    @Inject(OrgRepository) private readonly orgRepo: OrgRepository,
    @Inject(ScopeResolver) private readonly scope: ScopeResolver,
    @Inject(AuditWriter) private readonly audit: AuditWriter,
    @Inject(OutboxService) private readonly outbox: OutboxService,
    @Inject(TenantContext) private readonly context: TenantContext,
    @Inject(AuthRepository) private readonly authRepo: AuthRepository,
    @Inject(AuthTokenService) private readonly tokens: AuthTokenService,
    @Inject(SensitiveService) private readonly sensitive: SensitiveService,
    @Inject(StudioEngineService) private readonly studio: StudioEngineService,
    @Inject(RecordTypeRegistry)
    private readonly recordTypes: RecordTypeRegistry,
    @Inject(RecordSaveService) private readonly records: RecordSaveService,
    @Inject(RecordLockService) private readonly locks: RecordLockService,
  ) {}

  onModuleInit(): void {
    this.recordTypes.register(this.record);
  }

  // ── `02` §10.1 — the employee as a concurrency-guarded record ──────

  private readonly record: RecordTypeDefinition<EmployeeRow, EmployeeDetail> = {
    recordType: EMPLOYEE_RECORD_TYPE,
    errorPrefix: "EMPLOYEE",
    lockable: true,
    findForUpdate: ({ transaction }, id) =>
      this.repo.findEmployeeById(businessTxOf(transaction), id, true),
    notFound: () => employeeNotFound("Employee"),
    authorizeEdit: async (context, row) => {
      if (!scopeCovers(await this.scopeOf(context), row.id, "employee:write")) {
        throw employeeNotFound("Employee");
      }
    },
    canRead: async (context, row) =>
      this.rowReadable(await this.scopeOf(context), row.id),
    read: async (context, row) =>
      this.readDetail(
        businessTxOf(context.transaction),
        row,
        await this.scopeOf(context),
        principalOf(context.actor),
        context.request,
      ),
  };

  /** One save consults the scope in several callbacks — resolve it once. */
  private readonly scopes = new WeakMap<
    RecordContext,
    Promise<EmployeeScope>
  >();

  private scopeOf(context: RecordContext): Promise<EmployeeScope> {
    let scope = this.scopes.get(context);
    if (scope === undefined) {
      scope = this.scope.resolve(
        businessTxOf(context.transaction),
        principalOf(context.actor),
      );
      this.scopes.set(context, scope);
    }
    return scope;
  }

  /** The edit gate for the `identity` group's data — the PII fields, the
   *  account link and the addresses. The group key must cover THIS row (a
   *  bounded grant's identity-write doesn't reach past its bound). */
  private async authorizeIdentityEdit(
    context: RecordContext,
    row: EmployeeRow,
  ): Promise<void> {
    await this.record.authorizeEdit(context, row);
    if (!scopeGroupWrite(await this.scopeOf(context), "identity", row.id)) {
      throw permissionDenied(["identity:write"]);
    }
  }

  private assertNotPurged(row: EmployeeRow): void {
    if (row.purgedAt !== null) {
      throw employeeInvalidTransition("Employee", "update", "purged");
    }
  }

  private tenantId(): string {
    return this.context.require().tenantId;
  }

  private auditEntry(
    action: string,
    entityType: string,
    entityId: string,
    actor: AuthPrincipal,
    meta: EmployeeRequestMeta,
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

  private visibilityEnv(): VisibilityEnv {
    return {
      audit: this.audit,
      tenantId: this.tenantId(),
      withTx: (fn) => this.repo.withTx(fn),
      auditEntry: (a, t, e, actor, meta, extra) =>
        this.auditEntry(a, t, e, actor, meta, extra),
    };
  }

  /** §10 — the Purged view is `system-administrator`-only (role gate,
   *  not a permission key). */
  private viewGate(q: ListQuery, actor: AuthPrincipal): void {
    if (q.view === "purged" && !actor.roles.has(SEED_SYSADMIN_ROLE_KEY)) {
      throw permissionDenied([`role:${SEED_SYSADMIN_ROLE_KEY}`]);
    }
  }

  // ── §8.2/§8.3 row-scope + field-group gates (P2-T8) ──────────────
  //
  // EVERY employee-row read/write runs through the resolved scope:
  //   read keys  = `employee:read` | `team:read` (the subtree set) —
  //                plus the §8.3 self axis (the actor's linked employee
  //                is always self-readable for the base profile).
  //   write keys = the specific permission the route gates on
  //                (`employee:write`, `employee:archive`, …) — a bounded
  //                grant's key only covers rows inside its bound.
  // An out-of-scope row answers 404 — same posture as cross-tenant:
  // the row isn't in the caller's readable world at all.

  private static readonly READ_KEYS = ["employee:read", "team:read"];

  /** The person/link/assignment fields `PATCH /employees/:id` may
   *  write — the admin allowlist feeding the shared write tail. */
  private static readonly EMPLOYEE_PATCH_FIELDS = [
    "firstName",
    "middleName",
    "lastName",
    "preferredName",
    "workEmail",
    "phone",
    "personalEmail",
    "dateOfBirth",
    "userId",
    "workScheduleId",
    "holidayCalendarId",
  ] as const;

  /** Row-readable check (404 posture). `self` counts for the base
   *  profile — the §8.3 self column. */
  private assertRowReadable(scope: EmployeeScope, employeeId: string): void {
    if (!this.rowReadable(scope, employeeId)) {
      throw employeeNotFound("Employee");
    }
  }

  private rowReadable(scope: EmployeeScope, employeeId: string): boolean {
    return (
      scopeCoversAny(scope, employeeId, EmployeeService.READ_KEYS) ||
      employeeId === scope.ownEmployeeId
    );
  }

  /** The actor holds NO employee-read path at all — a list surface
   *  denies it (a row get maps to 404 instead). */
  private assertSomeReadPath(scope: EmployeeScope): void {
    if (
      !scopeHoldsKey(scope, EmployeeService.READ_KEYS) &&
      scope.ownEmployeeId === undefined
    ) {
      throw permissionDenied(["employee:read"]);
    }
  }

  /** Flat `identity:write` for the CREATE path — a row that doesn't
   *  exist yet can't be scope-checked; the flat key gate is the
   *  create-time posture (scope bounds EXISTING rows). */
  private assertIdentityWrite(actor: AuthPrincipal): void {
    if (!actor.permissions.has("identity:write")) {
      throw permissionDenied(["identity:write"]);
    }
  }

  /** The dto's `identity` group slice — §8.2's intersection: a grant
   *  covering BOTH the row and `identity:read`, or the §8.3 self
   *  column (identity read own). */
  private employeeDto(
    row: EmployeeRow,
    scope: EmployeeScope,
    customFields?: Record<string, unknown>,
  ): EmployeeDto {
    const identity = scopeGroupRead(scope, "identity", row.id);
    return {
      id: row.id,
      employeeNumber: row.employeeNumber,
      userId: row.userId,
      legalEntityId: row.legalEntityId,
      firstName: row.firstName,
      middleName: row.middleName,
      lastName: row.lastName,
      preferredName: row.preferredName,
      workEmail: row.workEmail,
      phone: row.phone,
      status: row.status,
      departmentId: row.departmentId,
      positionId: row.positionId,
      locationId: row.locationId,
      managerId: row.managerId,
      workScheduleId: row.workScheduleId,
      holidayCalendarId: row.holidayCalendarId,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      createdBy: row.createdBy,
      deletedAt: iso(row.deletedAt),
      purgedAt: iso(row.purgedAt),
      ...(identity
        ? { personalEmail: row.personalEmail, dateOfBirth: row.dateOfBirth }
        : {}),
      ...(customFields === undefined ? {} : { customFields }),
    };
  }

  /** config-engine §4.4 read filtering — the resolved form is born
   *  axis+group-filtered, so projecting the stored blob through its
   *  custom binding set is the omit-don't-error posture. Returns the
   *  filtered object plus the grouped keys actually exposed (the read-
   *  audit input). */
  private async customFieldsForRead(
    tx: BusinessTx,
    row: EmployeeRow,
    actor: AuthPrincipal,
    surfaceAxis: "admin" | "self" = "admin",
  ): Promise<{ values: Record<string, unknown>; groupedKeys: string[] }> {
    const stored =
      typeof row.customFields === "object" &&
      row.customFields !== null &&
      !Array.isArray(row.customFields)
        ? (row.customFields as Record<string, unknown>)
        : {};
    if (Object.keys(stored).length === 0) {
      return { values: {}, groupedKeys: [] };
    }
    const descriptor = await this.studio.resolveForm(
      "employee",
      surfaceAxis,
      { principal: actor, subjectEmployeeId: row.id },
      tx,
    );
    const custom = new Map<string, string | undefined>();
    for (const section of descriptor.sections) {
      for (const field of section.fields) {
        if (
          field.bindingKind === "custom" &&
          field.unresolved !== true &&
          !custom.has(field.bindingRef)
        ) {
          custom.set(field.bindingRef, field.group);
        }
      }
    }
    const values: Record<string, unknown> = {};
    const groupedKeys: string[] = [];
    for (const [key, value] of Object.entries(stored)) {
      if (!custom.has(key)) continue;
      values[key] = value;
      if (custom.get(key) !== undefined) groupedKeys.push(key);
    }
    return { values, groupedKeys };
  }

  // ── Reads ─────────────────────────────────────────────────────────

  async list(q: ListQuery, actor: AuthPrincipal, meta: EmployeeRequestMeta) {
    this.viewGate(q, actor);
    const tenantId = this.tenantId();
    const { rows, scope } = await this.repo.withTx(async (tx) => {
      const scope = await this.scope.resolve(tx, actor);
      this.assertSomeReadPath(scope);
      // The resolved row set: every grant's bounded (or unbounded)
      // union — `team:read` contributes its subtree, the self axis
      // contributes the actor's own record.
      const visible = scopeVisibleIds(scope, EmployeeService.READ_KEYS);
      const ids =
        visible === "all"
          ? undefined
          : [
              ...visible,
              ...(scope.ownEmployeeId === undefined
                ? []
                : [scope.ownEmployeeId]),
            ];
      if (ids !== undefined && ids.length === 0) {
        return { rows: [] as EmployeeRow[], scope };
      }
      const result = await this.repo.listEmployees(tx, {
        limit: (q.limit ?? 100) + 1,
        ...(q.q === undefined ? {} : { q: q.q }),
        ...(q.cursor === undefined ? {} : { cursor: q.cursor }),
        ...(q.status === undefined ? {} : { status: q.status }),
        ...(q.view === undefined ? {} : { view: q.view }),
        ...(q.managerId === undefined ? {} : { managerId: q.managerId }),
        ...(q.departmentId === undefined
          ? {}
          : { departmentId: q.departmentId }),
        ...(ids === undefined ? {} : { ids }),
      });
      // `07` §4 — restricted-group reads are audited. One entry per
      // page carrying the NON-OWN ids whose identity fields left (the
      // documents precedent: an owner reading their own group data
      // is routine, not an audited exposure).
      const exposed = result
        .slice(0, q.limit ?? 100)
        .filter(
          (r) =>
            r.id !== scope.ownEmployeeId &&
            scopeGroupRead(scope, "identity", r.id),
        )
        .map((r) => r.id);
      if (exposed.length > 0) {
        await this.audit.append(
          tx,
          tenantId,
          this.auditEntry(
            "employee.identity.read",
            "employee",
            exposed[0]!,
            actor,
            meta,
            {
              newValues: {
                view: q.view ?? "list",
                ids: exposed,
              },
            },
          ),
        );
      }
      return { rows: result, scope };
    });
    const limit = q.limit ?? 100;
    const items = rows.slice(0, limit);
    return {
      items: items.map((r) => this.employeeDto(r, scope)),
      nextCursor: rows.length > limit ? (items.at(-1)?.id ?? null) : null,
    };
  }

  async get(
    id: string,
    actor: AuthPrincipal,
    meta: EmployeeRequestMeta,
  ): Promise<EmployeeDetail> {
    return this.repo.withTx(async (tx) => {
      const row = await this.repo.findEmployeeById(tx, id);
      if (row === undefined) throw employeeNotFound("Employee");
      const scope = await this.scope.resolve(tx, actor);
      this.assertRowReadable(scope, id);
      return this.readDetail(tx, row, scope, actor, meta);
    });
  }

  /** The {@link EmployeeDetail} projection with its `07` §4 read audits.
   *  An owner reading their own record is routine — no audit. */
  private async readDetail(
    tx: BusinessTx,
    row: EmployeeRow,
    scope: EmployeeScope,
    actor: AuthPrincipal,
    meta: EmployeeRequestMeta,
  ): Promise<EmployeeDetail> {
    const { id } = row;
    const identity = scopeGroupRead(scope, "identity", id);
    const auditRead = async (action: string, fields: string[]) => {
      if (id === scope.ownEmployeeId) return;
      await this.audit.append(
        tx,
        this.tenantId(),
        this.auditEntry(action, "employee", id, actor, meta, {
          newValues: { fields },
        }),
      );
    };
    if (identity) {
      await auditRead("employee.identity.read", [
        "personalEmail",
        "dateOfBirth",
      ]);
    }
    const custom = await this.customFieldsForRead(tx, row, actor);
    // §13 — a read that exposes grouped custom values is audited once per
    // row read.
    if (custom.groupedKeys.length > 0) {
      await auditRead("employee.customfield.read", custom.groupedKeys.sort());
    }
    const detail: EmployeeDetail = {
      ...this.employeeDto(row, scope, custom.values),
      rowversion: row.rowversion,
      updatedBy: await this.writerOf(tx, row),
    };
    if (!identity) return detail;
    const rows = (await this.repo.listAddressesByEmployee(tx, id)).filter(
      ({ type }) => type === "home" || type === "mailing",
    );
    await this.auditAddressRead(tx, id, rows, scope, actor, meta);
    const addressOf = (type: AddressType) => {
      const address = rows.find((candidate) => candidate.type === type);
      return address === undefined ? null : toAddressDto(address);
    };
    detail.addresses = {
      home: addressOf("home"),
      mailing: addressOf("mailing"),
    };
    return detail;
  }

  private async writerOf(
    tx: BusinessTx,
    row: EmployeeRow,
  ): Promise<EmployeeDetail["updatedBy"]> {
    if (row.updatedBy === null) return null;
    const user = await this.repo.findUserById(tx, row.updatedBy);
    return user === undefined ? null : { id: user.id, name: user.displayName };
  }

  /** `07` §4 — restricted-group reads are audited: who saw the protected
   *  addresses, which rows, from where (never an owner's own). */
  private async auditAddressRead(
    tx: BusinessTx,
    employeeId: string,
    rows: readonly { id: string }[],
    scope: EmployeeScope,
    actor: AuthPrincipal,
    meta: EmployeeRequestMeta,
  ): Promise<void> {
    if (employeeId === scope.ownEmployeeId) return;
    await this.audit.append(
      tx,
      this.tenantId(),
      this.auditEntry(
        "employee.addresses.read",
        "address",
        employeeId,
        actor,
        meta,
        { newValues: { ids: rows.map((r) => r.id), count: rows.length } },
      ),
    );
  }

  async listEmployments(employeeId: string, actor: AuthPrincipal) {
    return this.repo.withTx(async (tx) => {
      const employee = await this.repo.findEmployeeById(tx, employeeId);
      if (employee === undefined) throw employeeNotFound("Employee");
      const scope = await this.scope.resolve(tx, actor);
      this.assertRowReadable(scope, employeeId);
      const rows = await this.repo.listEmploymentsByEmployee(tx, employeeId);
      return { items: rows.map(toEmploymentDto) };
    });
  }

  async getEmployment(id: string, actor: AuthPrincipal) {
    return this.repo.withTx(async (tx) => {
      const row = await this.repo.findEmploymentById(tx, id);
      if (row === undefined) throw employeeNotFound("Employment");
      const scope = await this.scope.resolve(tx, actor);
      this.assertRowReadable(scope, row.employeeId);
      return toEmploymentDto(row);
    });
  }

  /** Employment History (the sidebar's write path) — records an ENDED
   *  period on an existing employee: migration, backfill, a stint
   *  that predates this system's records. Lands the same honest shape
   *  as an organically-recorded history: ended employment +
   *  Termination + the hire/separation event pair — all marked
   *  `historical`. `employee.status` and the mirrors are NEVER touched:
   *  nothing transitions, the record only gains history. Covers
   *  "historical rehire" too — a second ended stint is just another
   *  add, no rehire special-casing needed. */
  async addEmployment(
    id: string,
    input: HistoricalEmploymentBody,
    actor: AuthPrincipal,
    meta: EmployeeRequestMeta,
  ) {
    const tenantId = this.tenantId();
    const result = await this.repo.withTx(async (tx) => {
      const employee = await this.repo.findEmployeeById(tx, id, true);
      if (employee === undefined) throw employeeNotFound("Employee");
      const scope = await this.scope.resolve(tx, actor);
      if (!scopeCovers(scope, id, "employee:write")) {
        throw employeeNotFound("Employee");
      }
      if (employee.purgedAt !== null) {
        throw employeeInvalidTransition(
          "Employee",
          "record employment history",
          "purged",
        );
      }
      const { employment, hireEvent } = await this.writeHistoricalEmployment(
        tx,
        employee,
        input,
        actor,
        meta,
      );
      return {
        item: toEmploymentDto(employment),
        event: toEventDto(hireEvent),
      };
    });
    await this.outbox.drainPending(tenantId).catch(() => {});
    return result;
  }

  async listLifecycleEvents(
    employeeId: string,
    actor: AuthPrincipal,
    meta: EmployeeRequestMeta,
  ) {
    const tenantId = this.tenantId();
    return this.repo.withTx(async (tx) => {
      const employee = await this.repo.findEmployeeById(tx, employeeId);
      if (employee === undefined) throw employeeNotFound("Employee");
      const scope = await this.scope.resolve(tx, actor);
      this.assertRowReadable(scope, employeeId);
      const rows = await this.repo.listLifecycleEventsByEmployee(
        tx,
        employeeId,
      );
      const revealCompensation = scopeGroupRead(
        scope,
        "compensation",
        employeeId,
      );
      // `07` §4 — projecting a promotion's comp block discloses
      // restricted-group data through the events surface; the read
      // audits exactly like the dedicated comp list does (non-owner
      // only, the `employee.notes.read` precedent — an owner reading
      // their own record is routine).
      if (revealCompensation && employeeId !== scope.ownEmployeeId) {
        const compEventIds = rows
          .filter((r) => {
            const payload = (r.payload ?? {}) as Record<string, unknown>;
            const changes = (payload["changes"] ?? {}) as Record<
              string,
              unknown
            >;
            return (
              payload["compensationRecordId"] !== undefined ||
              changes["compensation"] !== undefined
            );
          })
          .map((r) => r.id);
        if (compEventIds.length > 0) {
          await this.audit.append(
            tx,
            tenantId,
            this.auditEntry(
              "employee.compensation.read",
              "lifecycleEvent",
              employeeId,
              actor,
              meta,
              {
                newValues: {
                  employeeId,
                  ids: compEventIds,
                  count: compEventIds.length,
                },
              },
            ),
          );
        }
      }
      return {
        items: rows.map((r) => toEventDto(r, revealCompensation)),
      };
    });
  }

  // ── Addresses (identity group — the whole sub-resource) ──────────

  async listAddresses(
    employeeId: string,
    actor: AuthPrincipal,
    meta: EmployeeRequestMeta,
  ) {
    return this.repo.withTx(async (tx) => {
      const employee = await this.repo.findEmployeeById(tx, employeeId);
      if (employee === undefined) throw employeeNotFound("Employee");
      const scope = await this.scope.resolve(tx, actor);
      this.assertRowReadable(scope, employeeId);
      // The whole sub-resource is the `identity` group — §8.2: the row
      // stays readable, the group key decides whether it answers. The
      // §8.3 self column covers an employee's own addresses.
      if (!scopeGroupRead(scope, "identity", employeeId)) {
        throw permissionDenied(["identity:read"]);
      }
      const rows = await this.repo.listAddressesByEmployee(tx, employeeId);
      await this.auditAddressRead(tx, employeeId, rows, scope, actor, meta);
      return { items: rows.map(toAddressDto) };
    });
  }

  /** Guarded like the employee PATCH: the token is the EMPLOYEE's, and the
   *  write moves it — an address edit makes an older employee save stale. */
  async upsertAddress(
    employeeId: string,
    type: AddressType,
    { expectedRowversion, ...input }: AddressPutBody,
    actor: AuthPrincipal,
    meta: EmployeeRequestMeta,
  ) {
    return this.records.save(this.record, {
      recordId: employeeId,
      expectedRowversion,
      actor: toRecordActor(actor),
      request: meta,
      authorize: (context, row) => this.authorizeIdentityEdit(context, row),
      validate: ({ transaction }, row) => {
        this.assertNotPurged(row);
        return this.prepareAddress(
          businessTxOf(transaction),
          employeeId,
          type,
          input,
        );
      },
      write: async (context, _row, prepared) => {
        const tx = businessTxOf(context.transaction);
        const row = await this.writeAddress(
          tx,
          employeeId,
          prepared,
          actor,
          meta,
        );
        // §8.2's omit rule applies to WRITE responses too — a caller
        // with `identity:write` but not `identity:read` must not learn
        // the stored row's prior contents through the upsert echo.
        return {
          item: scopeGroupRead(
            await this.scopeOf(context),
            "identity",
            employeeId,
          )
            ? toAddressDto(row)
            : { id: row.id, employeeId: row.employeeId, type: row.type },
          rowversion: await this.bumpEmployee(
            tx,
            employeeId,
            actor,
            expectedRowversion,
          ),
        };
      },
    });
  }

  /** Same guard and same bump as {@link upsertAddress}. */
  async deleteAddress(
    employeeId: string,
    type: AddressType,
    { expectedRowversion }: AddressDeleteBody,
    actor: AuthPrincipal,
    meta: EmployeeRequestMeta,
  ) {
    return this.records.save(this.record, {
      recordId: employeeId,
      expectedRowversion,
      actor: toRecordActor(actor),
      request: meta,
      authorize: (context, row) => this.authorizeIdentityEdit(context, row),
      validate: (_context, row) => this.assertNotPurged(row),
      write: async ({ transaction }) => {
        const tx = businessTxOf(transaction);
        const deleted = await this.repo.deleteAddress(tx, employeeId, type);
        if (!deleted) throw employeeNotFound("Address");
        await this.audit.append(
          tx,
          this.tenantId(),
          this.auditEntry(
            "employee.address.deleted",
            "address",
            employeeId,
            actor,
            meta,
            { previousValues: { employeeId, type } },
          ),
        );
        return {
          item: { deleted: true },
          rowversion: await this.bumpEmployee(
            tx,
            employeeId,
            actor,
            expectedRowversion,
          ),
        };
      },
    });
  }

  /** Validates a sparse address upsert. `prefix` is where the address sits
   *  in the request body, so a rejection names the submitted field. */
  private async prepareAddress(
    tx: BusinessTx,
    employeeId: string,
    type: AddressType,
    input: AddressBodyInput,
    prefix?: string,
  ): Promise<PreparedAddress> {
    const existing = (
      await this.repo.listAddressesByEmployee(tx, employeeId)
    ).find((row) => row.type === type);
    if (input.line1 === undefined && existing === undefined) {
      // A sparse update may omit line1 only when the row already
      // exists — an insert without it has no valid address at all.
      throw validationFailed([
        {
          path: prefix === undefined ? "line1" : `${prefix}.line1`,
          message: "line1 is required",
        },
      ]);
    }
    // P4-T11: the write contract applies to the EFFECTIVE row, so a
    // legitimate sparse update of an already-complete row does not
    // have to repeat untouched fields — while an explicit null/absent
    // value that would leave a required field empty rejects here.
    const effective = {
      line1: input.line1 ?? existing?.line1 ?? "",
      line2:
        input.line2 === undefined ? (existing?.line2 ?? null) : input.line2,
      city: input.city === undefined ? (existing?.city ?? null) : input.city,
      state:
        input.state === undefined ? (existing?.state ?? null) : input.state,
      postalCode:
        input.postalCode === undefined
          ? (existing?.postalCode ?? null)
          : input.postalCode,
      country:
        input.country === undefined
          ? (existing?.country ?? null)
          : input.country,
    };
    await validateAddressWriteShape(this.repo, tx, effective, prefix);
    // Validate the effective row, but persist only keys the caller
    // actually supplied on an update. An insert of course needs the
    // complete effective row.
    const body: AddressBody =
      existing === undefined
        ? effective
        : (Object.fromEntries(
            (
              [
                "line1",
                "line2",
                "city",
                "state",
                "postalCode",
                "country",
              ] as const
            )
              .filter((key) => input[key] !== undefined)
              .map((key) => [key, effective[key]]),
          ) as AddressBody);
    return { type, input, body };
  }

  /** Writes one prepared address and its audit row. The caller moves the
   *  employee's `rowversion` in the same transaction. */
  private async writeAddress(
    tx: BusinessTx,
    employeeId: string,
    { type, input, body }: PreparedAddress,
    actor: AuthPrincipal,
    meta: EmployeeRequestMeta,
  ): Promise<AddressRow> {
    const row = await this.repo.upsertAddress(
      tx,
      employeeId,
      type,
      body,
      actor.userId,
    );
    await this.audit.append(
      tx,
      this.tenantId(),
      this.auditEntry(
        "employee.address.upserted",
        "address",
        row.id,
        actor,
        meta,
        { newValues: { employeeId, type, ...input } },
      ),
    );
    return row;
  }

  /** A child-only write still moves the employee's version. */
  private async bumpEmployee(
    tx: BusinessTx,
    id: string,
    actor: AuthPrincipal,
    expectedRowversion: number | undefined,
  ): Promise<number> {
    const saved = await this.repo.updateEmployeeRecord(
      tx,
      id,
      {},
      { actorId: actor.userId, expectedRowversion },
    );
    if (saved.outcome !== "updated") throw employeeNotFound("Employee");
    return saved.row.rowversion;
  }

  // ── §2.1 / §4.3 / §4.4 invariant checks ──────────────────────────

  /** §2.1 — normalize-compare across EVERY employment row (a bound
   *  number is retired forever; rehire needs a new one). The unique
   *  backstop catches the race loser. */
  private async assertEmployeeNumberFree(
    tx: BusinessTx,
    employeeNumber: string,
  ): Promise<void> {
    const existing = await this.repo.findEmploymentByEmployeeNumber(
      tx,
      employeeNumber,
    );
    if (existing !== undefined) throw employeeNumberTaken(employeeNumber);
  }

  /** §2.1 link — the User resolves in-tenant and isn't linked to
   *  another Employee (the partial unique backstops the race). */
  private async assertLinkable(
    tx: BusinessTx,
    userId: string,
    employeeId?: string,
  ): Promise<void> {
    const user = await this.repo.findUserById(tx, userId);
    if (user === undefined) throw employeeInactiveReference("userId");
    const linked = await this.repo.findEmployeeByUserId(tx, userId);
    if (
      linked !== undefined &&
      (employeeId === undefined ||
        linked.id.toLowerCase() !== employeeId.toLowerCase())
    ) {
      throw employeeUserLinked();
    }
  }

  /** §4.3 — new writes resolve only ACTIVE org refs (archived/
   *  tombstoned rows stay valid history but accept no new writes).
   *  `allowArchived` is the HISTORICAL mode: a reconstructed past
   *  period legitimately points at org rows that have since been
   *  archived — the ref must exist, its liveness is irrelevant. */
  private async assertOrgRefs(
    tx: BusinessTx,
    refs: {
      legalEntityId?: string | null | undefined;
      departmentId?: string | null | undefined;
      positionId?: string | null | undefined;
      gradeId?: string | null | undefined;
      costCenterId?: string | null | undefined;
      locationId?: string | null | undefined;
      workScheduleId?: string | null | undefined;
      holidayCalendarId?: string | null | undefined;
    },
    opts: { allowArchived?: boolean } = {},
  ): Promise<void> {
    const check = async (
      field: keyof typeof refs,
      find: (
        tx: BusinessTx,
        id: string,
      ) => Promise<{ active: boolean } | undefined>,
    ) => {
      const id = refs[field];
      if (id === undefined || id === null) return;
      const row = await find(tx, id);
      if (row === undefined || (!opts.allowArchived && !row.active)) {
        throw employeeInactiveReference(field);
      }
    };
    await check("legalEntityId", (t, id) =>
      this.orgRepo.findLegalEntityById(t, id),
    );
    await check("departmentId", (t, id) =>
      this.orgRepo.findDepartmentById(t, id),
    );
    await check("positionId", (t, id) => this.orgRepo.findPositionById(t, id));
    await check("gradeId", (t, id) => this.orgRepo.findGradeById(t, id));
    await check("costCenterId", (t, id) =>
      this.orgRepo.findCostCenterById(t, id),
    );
    await check("locationId", (t, id) => this.orgRepo.findLocationById(t, id));
    await check("workScheduleId", (t, id) =>
      this.orgRepo.findWorkScheduleById(t, id),
    );
    await check("holidayCalendarId", (t, id) =>
      this.orgRepo.findHolidayCalendarById(t, id),
    );
  }

  /** §4.4 — the manager must be a live, employed employee, and the
   *  upward chain from them must not reach the written employee
   *  (self-assign is the trivial loop). >25 hops rejects as probable
   *  data bug; the visited set keeps a corrupted chain bounded. Caller
   *  takes the manager advisory lock first. */
  private async assertManagerValid(
    tx: BusinessTx,
    managerId: string,
    employeeId: string | undefined,
    assignmentDate?: string,
  ): Promise<void> {
    const manager = await this.repo.findEmployeeById(tx, managerId);
    if (
      manager === undefined ||
      manager.deletedAt !== null ||
      manager.status === "separated"
    ) {
      throw employeeInactiveReference("managerId");
    }
    if (
      employeeId !== undefined &&
      managerId.toLowerCase() === employeeId.toLowerCase()
    ) {
      throw employeeCycle("Employee");
    }
    const seen = new Set<string>();
    if (employeeId !== undefined) seen.add(employeeId.toLowerCase());
    let cursor: string | null = manager.managerId;
    let hops = 0;
    while (cursor !== null) {
      hops += 1;
      const key = cursor.toLowerCase();
      if (seen.has(key) || hops > MAX_MANAGER_HOPS) {
        throw employeeCycle("Employee");
      }
      seen.add(key);
      const node = await this.repo.findEmployeeById(tx, cursor);
      if (node === undefined) break;
      cursor = node.managerId;
    }
    // §3.2 forward guard — the manager's own TIMELINE must be able to
    // host the assignment at its date: an employment period covers it
    // (so the manager is/will be employed then), and no separation on
    // that period lands on/before it. An already-separated manager
    // fails liveness above — this guards the subtler cases: a pending
    // separation the assignment would outlive, a date in a gap between
    // periods, or a backdated assignment into a period whose
    // separation precedes it. Separations match their period by
    // `payload.employmentId`, not date containment — adjacent periods
    // share a boundary date, and a superseded pending separation's
    // date no longer binds anything.
    if (assignmentDate !== undefined) {
      const covering = await this.repo.findEmploymentAt(
        tx,
        managerId,
        assignmentDate,
      );
      if (covering === undefined) {
        throw employeeManagerSeparated(
          "the manager has no employment period covering the assignment date",
          {
            managerId,
            assignmentDate,
            reason: "no-covering-employment",
          },
        );
      }
      const managerEvents = await this.repo.listLifecycleEventsByEmployee(
        tx,
        managerId,
      );
      const superseded = new Set(
        managerEvents
          .map(
            (e) =>
              (e.payload as Record<string, unknown> | null)?.[
                "correctsEventId"
              ],
          )
          .filter((id): id is string => typeof id === "string"),
      );
      const conflicting = managerEvents.find(
        (e) =>
          (e.type === "resignation" || e.type === "termination") &&
          !superseded.has(e.id) &&
          (e.payload as Record<string, unknown> | null)?.["employmentId"] ===
            covering.id &&
          e.effectiveDate <= assignmentDate,
      );
      if (conflicting !== undefined) {
        throw employeeManagerSeparated(
          "the manager has a separation recorded on or before the assignment date",
          {
            managerId,
            assignmentDate,
            separationEffectiveDate: conflicting.effectiveDate,
            reason: "separation-predates-assignment",
          },
        );
      }
    }
  }

  // ── Denormalized mirrors (§2.1) ───────────────────────────────────

  /** The 6 employment-backed mirrors — recomputed from the ACTIVE
   *  employment row after every applied employment write. `status` is
   *  NOT here — it's domain state moved by its own event fields. */
  private async syncMirrors(
    tx: BusinessTx,
    employeeId: string,
    employment: EmploymentRow,
    actorId?: string,
  ): Promise<EmployeeRow> {
    const row = await this.repo.updateEmployee(tx, employeeId, {
      employeeNumber: employment.employeeNumber,
      legalEntityId: employment.legalEntityId,
      departmentId: employment.departmentId,
      positionId: employment.positionId,
      locationId: employment.locationId,
      managerId: employment.managerId,
      ...(actorId === undefined ? {} : { updatedBy: actorId }),
    });
    if (row === undefined) throw employeeNotFound("Employee");
    return row;
  }

  /** Employment row state from its dates (§2.1 [DECIDED] derivation). */
  private employmentStatus(
    startDate: string,
    endDate: string | null | undefined,
  ): "active" | "future" | "ended" {
    const t = today();
    if (endDate !== null && endDate !== undefined && endDate <= t) {
      return "ended";
    }
    return startDate > t ? "future" : "active";
  }

  // ── §3.3 latest-mover math ────────────────────────────────────────

  /** field-key → the applied event last moving it, by (effectiveDate,
   *  createdAt). A backdated event never rewrites a newer-dated mover's
   *  field — §3.3's "does NOT rewrite later rows". */
  private async moverMap(
    tx: BusinessTx,
    employeeId: string,
  ): Promise<Map<string, { effectiveDate: string; createdAt: Date }>> {
    const applied = await this.repo.listAppliedLifecycleEvents(tx, employeeId);
    const movers = new Map<
      string,
      { effectiveDate: string; createdAt: Date }
    >();
    for (const event of applied) {
      for (const key of fieldsTouched(event)) {
        const prev = movers.get(key);
        const later =
          prev === undefined ||
          event.effectiveDate > prev.effectiveDate ||
          (event.effectiveDate === prev.effectiveDate &&
            event.createdAt > prev.createdAt);
        if (later) {
          movers.set(key, {
            effectiveDate: event.effectiveDate,
            createdAt: event.createdAt,
          });
        }
      }
    }
    return movers;
  }

  /** Employment-column writes through the mover map — only fields the
   *  new event is the latest-dated mover of actually write. */
  private async applyEmploymentChanges(
    tx: BusinessTx,
    employee: EmployeeRow,
    employment: EmploymentRow,
    effectiveDate: string,
    fields: Record<string, string | null>,
    actorId?: string,
  ): Promise<{
    applied: Record<string, { from: unknown; to: unknown }>;
    superseded: Record<string, { from: unknown; to: unknown }>;
  }> {
    const movers = await this.moverMap(tx, employee.id);
    const applied: Record<string, { from: unknown; to: unknown }> = {};
    const superseded: Record<string, { from: unknown; to: unknown }> = {};
    const patch: UpdateEmploymentPatch = {};
    const row = employment as unknown as Record<string, unknown>;
    for (const [field, to] of Object.entries(fields)) {
      const from = row[field];
      const mover = movers.get(`${employment.id}:${field}`);
      if (mover === undefined || effectiveDate >= mover.effectiveDate) {
        (patch as Record<string, unknown>)[field] = to;
        applied[field] = { from, to };
      } else {
        superseded[field] = { from, to };
      }
    }
    if (Object.keys(patch).length > 0) {
      await this.repo.updateEmployment(tx, employment.id, {
        ...patch,
        ...(actorId === undefined ? {} : { updatedBy: actorId }),
      });
    }
    return { applied, superseded };
  }

  /** `employee.status` write through the same mover map — SCOPED to
   *  the employment period the event belongs to (`$id:employee-status`).
   *  Status truth resets per period: a suspension recorded on an ENDED
   *  employment must never suppress a status write for the new one
   *  (the ghost-mover class — an ended period's Jun-20 suspension
   *  blocking a Jun-16 rehire). */
  private async applyEmployeeStatus(
    tx: BusinessTx,
    employee: EmployeeRow,
    employment: EmploymentRow,
    effectiveDate: string,
    to: string,
    actorId?: string,
  ): Promise<boolean> {
    const movers = await this.moverMap(tx, employee.id);
    const mover = movers.get(`${employment.id}:employee-status`);
    if (mover !== undefined && effectiveDate < mover.effectiveDate) {
      return false;
    }
    await this.repo.updateEmployee(tx, employee.id, {
      status: to as EmployeeStatus,
      ...(actorId === undefined ? {} : { updatedBy: actorId }),
    });
    return true;
  }

  // ── Hire (§3.2 — creates Employee + Employment + event + outbox +
  //     audit in ONE tx) ─────────────────────────────────────────────

  async hire(
    input: HireBody,
    actor: AuthPrincipal,
    meta: EmployeeRequestMeta,
    opts: { sendInvite?: boolean; homeAddress?: AddressBody } = {},
  ) {
    const tenantId = this.tenantId();
    // The `identity` group gates person-PII AND the account link — a
    // caller without `identity:write` must not bind a login account to
    // the employee they're creating. The import's sendInvite carries
    // the same requirement: it mints a user + binds user_id.
    if (
      input.personalEmail !== undefined ||
      input.dateOfBirth !== undefined ||
      (input.userId !== undefined && input.userId !== null) ||
      opts.sendInvite === true
    ) {
      this.assertIdentityWrite(actor);
    }
    const result = await this.repo.withTx(async (tx) => {
      // Manager-graph writes serialize under the advisory lock (same
      // contract as the org forests — checks read the graph first).
      await this.repo.acquireManagerLock(tx);
      await this.assertEmployeeNumberFree(tx, input.employeeNumber);
      if (input.userId !== undefined && input.userId !== null) {
        await this.assertLinkable(tx, input.userId);
      }
      const employmentStatus = this.employmentStatus(
        input.startDate,
        input.endDate,
      );
      // Employee-level settings describe the record as it stands
      // now, not the old period — they validate live on both paths.
      await this.assertOrgRefs(tx, {
        workScheduleId: input.workScheduleId,
        holidayCalendarId: input.holidayCalendarId,
      });
      // An already-ended first period is HISTORICAL data, not an
      // error — but the caller must say so. The confirm lands the
      // coherent end-state: separated employee + ended period + its
      // honest hire/separation event pair. Employment refs validate
      // through the writer's own rules below (existence incl.
      // archived, manager resolves — liveness says nothing about the
      // old period); only the live path further down runs
      // liveness/DAG/date checks.
      if (employmentStatus === "ended") {
        // A period ending TODAY is still active — the writer accepts
        // only strictly-past ends, so the confirm path can't land
        // it. Direct error, not the confirmation gate.
        if (input.endDate != null && input.endDate >= today()) {
          throw employeeInvalidEvent(
            "an employment ending today is still active — record it without endDate, then record the separation when the date passes",
          );
        }
        if (input.confirmHistorical !== true) throw employeePastPeriod();
        const employee = await this.repo.insertEmployee(tx, {
          firstName: input.firstName,
          middleName: input.middleName ?? null,
          lastName: input.lastName,
          preferredName: input.preferredName ?? null,
          workEmail: input.workEmail ?? null,
          personalEmail: input.personalEmail ?? null,
          phone: input.phone ?? null,
          dateOfBirth: input.dateOfBirth ?? null,
          userId: input.userId ?? null,
          status: "separated",
          workScheduleId: input.workScheduleId ?? null,
          holidayCalendarId: input.holidayCalendarId ?? null,
          createdBy: actor.userId,
        });
        const { employment, hireEvent } = await this.writeHistoricalEmployment(
          tx,
          employee,
          { ...input, endDate: input.endDate! },
          actor,
          meta,
        );
        await this.outbox.append(tx, tenantId, {
          type: "employee.created",
          payload: {
            tenant_id: tenantId,
            employeeId: employee.id,
            actorId: actor.userId,
          },
        });
        const scope = await this.scope.resolve(tx, actor);
        await this.audit.append(
          tx,
          tenantId,
          this.auditEntry(
            "employee.created",
            "employee",
            employee.id,
            actor,
            meta,
            { newValues: this.employeeDto(employee, scope) },
          ),
        );
        return {
          item: this.employeeDto(employee, scope),
          employment: toEmploymentDto(employment),
          event: toEventDto(hireEvent),
        };
      }
      const managerId = input.managerId ?? null;
      if (managerId !== null) {
        await this.assertManagerValid(
          tx,
          managerId,
          undefined,
          input.startDate,
        );
      }
      await this.assertOrgRefs(tx, {
        legalEntityId: input.legalEntityId,
        departmentId: input.departmentId,
        positionId: input.positionId,
        gradeId: input.gradeId,
        costCenterId: input.costCenterId,
        locationId: input.locationId,
      });
      const employee = await this.repo.insertEmployee(tx, {
        firstName: input.firstName,
        middleName: input.middleName ?? null,
        lastName: input.lastName,
        preferredName: input.preferredName ?? null,
        workEmail: input.workEmail ?? null,
        personalEmail: input.personalEmail ?? null,
        phone: input.phone ?? null,
        dateOfBirth: input.dateOfBirth ?? null,
        userId: input.userId ?? null,
        status: "active",
        workScheduleId: input.workScheduleId ?? null,
        holidayCalendarId: input.holidayCalendarId ?? null,
        createdBy: actor.userId,
      });
      // §7.4 sendInvite (P2-T9) — the invite's three writes (User +
      // UserToken + employee.user_id) land INSIDE the row's tx: an
      // imported hire is one atomic unit, so a token that can't mint
      // rolls the hire back with the row's error. Only the live path —
      // a confirmed-historical hire gets no account.
      if (opts.sendInvite === true) {
        await this.issueImportInvite(tx, employee.id, input, actor, meta);
      }
      // §7.2's address.* columns land as the 'home' row INSIDE the
      // hire's tx — the imported row is one atomic unit.
      if (opts.homeAddress !== undefined) {
        const homeAddress = {
          line1: opts.homeAddress.line1,
          line2: opts.homeAddress.line2 ?? null,
          city: opts.homeAddress.city ?? null,
          state: opts.homeAddress.state ?? null,
          postalCode: opts.homeAddress.postalCode ?? null,
          country: opts.homeAddress.country ?? null,
        };
        await validateAddressWriteShape(this.repo, tx, homeAddress, "address");
        await this.repo.upsertAddress(
          tx,
          employee.id,
          "home",
          homeAddress,
          actor.userId,
        );
      }
      const employment = await this.repo.insertEmployment(tx, {
        employeeId: employee.id,
        legalEntityId: input.legalEntityId,
        employeeNumber: input.employeeNumber,
        employmentType: input.employmentType ?? null,
        employmentBasis: input.employmentBasis ?? null,
        startDate: input.startDate,
        endDate: input.endDate ?? null,
        probationEndDate: input.probationEndDate ?? null,
        status: employmentStatus,
        jobTitle: input.jobTitle ?? null,
        departmentId: input.departmentId ?? null,
        positionId: input.positionId ?? null,
        gradeId: input.gradeId ?? null,
        costCenterId: input.costCenterId ?? null,
        locationId: input.locationId ?? null,
        managerId,

        createdBy: actor.userId,
      });
      let row = employee;
      // Mirrors sync only once the employment is the CURRENT row — a
      // `future` hire activates on its start date (§2.1/§3.3).
      if (employmentStatus === "active") {
        row = await this.syncMirrors(tx, employee.id, employment, actor.userId);
      }
      const event = await this.repo.insertLifecycleEvent(tx, {
        employeeId: employee.id,
        type: "hire",
        effectiveDate: input.startDate,
        payload: { employmentId: employment.id, employment: employment },
        actorId: actor.userId,
        appliedAt: new Date(), // the §3.2 mutation ran — the row exists

        createdBy: actor.userId,
      });
      await this.outbox.append(tx, tenantId, {
        type: "employee.hired",
        payload: {
          tenant_id: tenantId,
          employeeId: employee.id,
          employmentId: employment.id,
          effectiveDate: input.startDate,
          actorId: actor.userId,
        },
      });
      await this.outbox.append(tx, tenantId, {
        type: "employee.created",
        payload: {
          tenant_id: tenantId,
          employeeId: employee.id,
          actorId: actor.userId,
        },
      });
      const scope = await this.scope.resolve(tx, actor);
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          "employee.created",
          "employee",
          employee.id,
          actor,
          meta,
          { newValues: this.employeeDto(row, scope) },
        ),
      );
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          "employee.hired",
          "lifecycleEvent",
          event.id,
          actor,
          meta,
          {
            newValues: {
              employeeId: employee.id,
              employmentId: employment.id,
              effectiveDate: input.startDate,
            },
          },
        ),
      );
      return {
        item: this.employeeDto(row, scope),
        employment: toEmploymentDto(employment),
        event: toEventDto(event),
      };
    });
    await this.outbox.drainPending(tenantId).catch(() => {});
    return result;
  }

  // ── PATCH — person fields + link + employee-level assignment ──────

  async update(
    id: string,
    { expectedRowversion, addresses, ...patch }: EmployeePatchBody,
    actor: AuthPrincipal,
    meta: EmployeeRequestMeta,
  ): Promise<{ item: SavedEmployee }> {
    // `identity:write` gates the PII fields, the addresses AND the
    // account link — link/unlink/relink is an identity operation, not a
    // plain `employee:write` field edit.
    const touchesIdentity =
      patch.personalEmail !== undefined ||
      patch.dateOfBirth !== undefined ||
      patch.userId !== undefined ||
      addresses?.home !== undefined ||
      addresses?.mailing !== undefined;
    const result = await this.records.save(this.record, {
      recordId: id,
      expectedRowversion,
      actor: toRecordActor(actor),
      request: meta,
      authorize: (context, row) =>
        touchesIdentity
          ? this.authorizeIdentityEdit(context, row)
          : this.record.authorizeEdit(context, row),
      validate: async ({ transaction }, existing) => {
        const tx = businessTxOf(transaction);
        this.assertNotPurged(existing);
        if (patch.userId !== undefined && patch.userId !== null) {
          await this.assertLinkable(tx, patch.userId, id);
        }
        await this.assertOrgRefs(tx, {
          workScheduleId: patch.workScheduleId,
          holidayCalendarId: patch.holidayCalendarId,
        });
        const prepared: PreparedAddress[] = [];
        for (const type of ["home", "mailing"] as const) {
          const input = addresses?.[type];
          if (input === undefined) continue;
          prepared.push(
            await this.prepareAddress(tx, id, type, input, `addresses.${type}`),
          );
        }
        return prepared;
      },
      write: async (context, existing, prepared) => {
        const tx = businessTxOf(context.transaction);
        // Addresses land first: the custom-field rules read the stored
        // home address, and must see the one this save submits.
        for (const address of prepared) {
          await this.writeAddress(tx, id, address, actor, meta);
        }
        const row = await this.writeEmployeeFields(
          tx,
          existing,
          patch,
          EmployeeService.EMPLOYEE_PATCH_FIELDS,
          actor,
          meta,
          "admin",
          { expectedRowversion, childRowsChanged: prepared.length > 0 },
        );
        return {
          item: (await this.record.canRead(context, row))
            ? await this.record.read(context, row)
            : { id: row.id, rowversion: row.rowversion },
        };
      },
    });
    await this.outbox.drainPending(this.tenantId()).catch(() => {});
    return result;
  }

  /** The shared person-field write tail — diff the allowlisted
   *  `fields` against the stored row, write, land the
   *  `employee.updated` outbox + audit pair in the same tx, return the
   *  stored row. `update` (admin-side `employee:write`) and
   *  `updateSelfProfile` (§10's self axis) ride it with different
   *  field allowlists — the gate differs, the write never does. */
  private async writeEmployeeFields(
    tx: BusinessTx,
    existing: EmployeeRow,
    patch: Record<string, unknown>,
    fields: readonly string[],
    actor: AuthPrincipal,
    meta: EmployeeRequestMeta,
    customSurfaceAxis: "admin" | "self",
    save: {
      expectedRowversion?: number;
      /** The same save wrote address rows — the version moves even when
       *  no employee column does. */
      childRowsChanged?: boolean;
    } = {},
  ): Promise<EmployeeRow> {
    const { id } = existing;
    const tenantId = this.tenantId();
    const changed: Record<string, { from: unknown; to: unknown }> = {};
    const write: Omit<UpdateEmployeePatch, "updatedBy"> = {};
    const existingRow = existing as unknown as Record<string, unknown>;

    // config-engine §4.2 — custom values validate through the studio
    // engine BEFORE the host write. The engine returns the blob merged
    // under the row lock; audit granularity stays per submitted key
    // (`customFields.<key>`), never the whole blob.
    const customInput = patch["customFields"];
    if (
      typeof customInput === "object" &&
      customInput !== null &&
      !Array.isArray(customInput)
    ) {
      const values = customInput as Record<string, unknown>;
      const validated = await this.studio.validateValues(tx, {
        target: "employee",
        surfaceAxis: customSurfaceAxis,
        employeeId: id,
        caller: { principal: actor, subjectEmployeeId: id },
        values,
        hostPatch: Object.fromEntries(
          Object.entries(patch).filter(([key]) => key !== "customFields"),
        ),
      });
      const before =
        typeof existing.customFields === "object" &&
        existing.customFields !== null &&
        !Array.isArray(existing.customFields)
          ? (existing.customFields as Record<string, unknown>)
          : {};
      let differs = false;
      for (const key of Object.keys(values)) {
        const from = before[key];
        const to = validated.mergedCustomFields[key];
        if (JSON.stringify(from) === JSON.stringify(to)) continue;
        differs = true;
        changed[`customFields.${key}`] = {
          from: from === undefined ? null : from,
          to: to === undefined ? null : to,
        };
      }
      if (differs) write.customFields = validated.mergedCustomFields;
    }

    for (const f of fields) {
      const to = patch[f];
      if (to === undefined) continue;
      const from = existingRow[f];
      if (from === to) continue;
      (write as Record<string, unknown>)[f] = to;
      changed[f] = { from, to };
    }
    const columnsChanged = Object.keys(write).length > 0;
    if (!columnsChanged && save.childRowsChanged !== true) return existing;
    let saved;
    try {
      saved = await this.repo.updateEmployeeRecord(tx, id, write, {
        actorId: actor.userId,
        expectedRowversion: save.expectedRowversion,
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw employeeUserLinked();
      throw error;
    }
    if (saved.outcome !== "updated") throw employeeNotFound("Employee");
    if (!columnsChanged) return saved.row;
    await this.outbox.append(tx, tenantId, {
      type: "employee.updated",
      payload: {
        tenant_id: tenantId,
        employeeId: id,
        changedFields: Object.keys(changed),
        actorId: actor.userId,
      },
    });
    await this.audit.append(
      tx,
      tenantId,
      this.auditEntry("employee.updated", "employee", id, actor, meta, {
        changedFields: Object.keys(changed),
        previousValues: Object.fromEntries(
          Object.entries(changed).map(([k, v]) => [k, v.from]),
        ),
        newValues: Object.fromEntries(
          Object.entries(changed).map(([k, v]) => [k, v.to]),
        ),
      }),
    );
    return saved.row;
  }

  // ── §10's ESS surface (P2-T11 — `/bff/v1/` delegates here) ───────
  //
  // The self axis IS the authorization: `ScopeResolver`'s
  // `ownEmployeeId` + the §8.3 self column, never a parallel path and
  // never "skip authz". The Phase-2 write carve-out is the two
  // non-grouped fields (preferredName/phone) + the §6 contacts/
  // dependants rows (RowsetService's `*Own` methods); grouped self-
  // writes stay Phase-3's approval-gated PATCH.

  /** The fields §10 lets a linked employee write on their own row —
   *  the `base` self cell is `read`-only, so this set is the WHOLE
   *  Phase-2 self-write vocabulary. */
  private static readonly SELF_WRITE_FIELDS = [
    "preferredName",
    "phone",
  ] as const;

  /** The current `user_id → employee` link only — for callers that must key
   *  authorization/cache state on the link without paying for a DTO build. */
  async selfEmployeeId(actor: AuthPrincipal): Promise<string | undefined> {
    return this.repo.withTx(
      async (tx) =>
        (await this.repo.findEmployeeByUserId(tx, actor.userId))?.id,
    );
  }

  /** §2.1's link chain materialized — the caller's own employee DTO
   *  projected through their resolved scope, `null` unlinked (the
   *  ESS `me` block; `/me/profile` wraps it + the sub-resources). */
  async selfProfile(
    actor: AuthPrincipal,
    opts: { includeCustomFields?: boolean } = {},
  ): Promise<EmployeeDto | null> {
    return this.repo.withTx(async (tx) => {
      const scope = await this.scope.resolve(tx, actor);
      if (scope.ownEmployeeId === undefined) return null;
      const row = await this.repo.findEmployeeById(tx, scope.ownEmployeeId);
      if (row === undefined) return null;
      if (opts.includeCustomFields !== true) {
        return this.employeeDto(row, scope);
      }
      const custom = await this.customFieldsForRead(tx, row, actor, "self");
      return this.employeeDto(row, scope, custom.values);
    });
  }

  /** `PATCH /bff/v1/me/profile` — the actor's own row + the
   *  SELF_WRITE_FIELDS allowlist. The field gate is upstream (the
   *  BFF's per-field 422); whatever reaches here writes through the
   *  SAME machinery as an admin PATCH (diff → row + outbox + audit).
   *  It checks no `expectedRowversion` — declared on the endpoint — but
   *  bumps it like every other write. */
  async updateSelfProfile(
    patch: SelfProfilePatchBody,
    actor: AuthPrincipal,
    meta: EmployeeRequestMeta,
  ) {
    const tenantId = this.tenantId();
    const result = await this.repo.withTx(async (tx) => {
      const scope = await this.scope.resolve(tx, actor);
      const id = scope.ownEmployeeId;
      if (id === undefined) throw employeeNotLinked();
      const existing = await this.repo.findEmployeeById(tx, id, true);
      if (existing === undefined) throw employeeNotFound("Employee");
      // Re-verify the §2.1 link UNDER the row lock — an unlink
      // landing between `scope.resolve` and the lock must not let a
      // former owner write (EvalPlanQual's locked read sees the
      // latest committed userId; the check serializes against the
      // unlink itself).
      if (existing.userId !== actor.userId) throw employeeNotLinked();
      if (existing.purgedAt !== null) {
        throw employeeInvalidTransition("Employee", "update", "purged");
      }
      const row = await this.writeEmployeeFields(
        tx,
        existing,
        patch,
        EmployeeService.SELF_WRITE_FIELDS,
        actor,
        meta,
        "self",
      );
      const custom = await this.customFieldsForRead(tx, row, actor, "self");
      return { item: this.employeeDto(row, scope, custom.values) };
    });
    await this.outbox.drainPending(tenantId).catch(() => {});
    return result;
  }

  /** §8.3's directory-subset projection — base profile fields only,
   *  NEVER grouped data (the joined read carries no grouped columns,
   *  so a leak is impossible by construction). Org refs resolve to
   *  `{id, display}` so clients never follow-up-fetch names. */
  private directoryEntryDto(row: DirectoryEntryRow): EssDirectoryEntry {
    const e = row.employee;
    return {
      id: e.id,
      employeeNumber: e.employeeNumber,
      firstName: e.firstName,
      preferredName: e.preferredName,
      lastName: e.lastName,
      workEmail: e.workEmail,
      status: e.status,
      jobTitle: row.jobTitle,
      department:
        e.departmentId === null
          ? null
          : { id: e.departmentId, name: row.departmentName ?? "" },
      position:
        e.positionId === null
          ? null
          : { id: e.positionId, title: row.positionTitle ?? "" },
      location:
        e.locationId === null
          ? null
          : { id: e.locationId, name: row.locationName ?? "" },
      managerId: e.managerId,
    };
  }

  private pageDirectoryRows(
    rows: DirectoryEntryRow[],
    limit: number,
  ): { items: EssDirectoryEntry[]; nextCursor: string | null } {
    const items = rows.slice(0, limit);
    return {
      items: items.map((r) => this.directoryEntryDto(r)),
      nextCursor:
        rows.length > limit ? (items.at(-1)?.employee.id ?? null) : null,
    };
  }

  /**
   * `GET /bff/v1/directory` — §10's org-scoped subset. Recorded Phase-2
   *  scope decision: the directory is the tenant's LIVE employee set
   *  (`separated` excluded — a directory lists current coworkers;
   *  "org-scoped" means the tenant's org, not a narrower bound). Gate:
   *  any linked employee (§8.3's org self cell IS the directory read)
   *  or an `org:read` holder — an unlinked, grant-less principal 403s.
   */
  async directory(
    q: { cursor?: string | undefined; limit?: number | undefined },
    actor: AuthPrincipal,
  ) {
    const limit = q.limit ?? 100;
    const rows = await this.repo.withTx(async (tx) => {
      const scope = await this.scope.resolve(tx, actor);
      if (
        !scopeHoldsKey(scope, ["org:read"]) &&
        scope.ownEmployeeId === undefined
      ) {
        throw permissionDenied(["org:read"]);
      }
      return this.repo.listDirectoryEntries(tx, {
        limit: limit + 1,
        ...(q.cursor === undefined ? {} : { cursor: q.cursor }),
      });
    });
    return this.pageDirectoryRows(rows, limit);
  }

  /**
   * `GET /bff/v1/team` — `13` §1's manager-self-service subtree via
   *  the existing scope mechanics: the `team:read` resolved set
   *  (manager's own subtree when `scopeManagerId` binds, else rooted
   *  at the actor's own employee). A holder with an empty subtree
   *  answers an empty page; a principal holding NO `team:read` grant
   *  denies 403 — the recorded non-manager shape (manager-self-service
   *  is a granted capability, not an every-employee surface).
   */
  async team(
    q: { cursor?: string | undefined; limit?: number | undefined },
    actor: AuthPrincipal,
  ) {
    const limit = q.limit ?? 100;
    const rows = await this.repo.withTx(async (tx) => {
      const scope = await this.scope.resolve(tx, actor);
      if (!scopeHoldsKey(scope, ["team:read"])) {
        throw permissionDenied(["team:read"]);
      }
      const visible = scopeVisibleIds(scope, ["team:read"]);
      if (visible !== "all" && visible.size === 0) {
        return [] as DirectoryEntryRow[];
      }
      return this.repo.listDirectoryEntries(tx, {
        limit: limit + 1,
        ...(visible === "all" ? {} : { ids: [...visible] }),
        ...(q.cursor === undefined ? {} : { cursor: q.cursor }),
      });
    });
    return this.pageDirectoryRows(rows, limit);
  }

  // ── §3.2 lifecycle events — the card's spine ─────────────────────

  /** POST /employees/:id/lifecycle-events — validates the per-type
   *  guards, applies the state mutation (unless future-dated →
   *  recorded pending), then lands event + outbox + audit in ONE tx. */
  async recordEvent(
    employeeId: string,
    input: LifecycleEventBody,
    actor: AuthPrincipal,
    meta: EmployeeRequestMeta,
  ) {
    const tenantId = this.tenantId();
    const result = await this.repo.withTx(async (tx) => {
      if (this.eventTouchesManager(input)) {
        await this.repo.acquireManagerLock(tx);
      }
      const employee = await this.repo.findEmployeeById(tx, employeeId, true);
      if (employee === undefined) throw employeeNotFound("Employee");
      const scope = await this.scope.resolve(tx, actor);
      if (!scopeCovers(scope, employeeId, "employee:write")) {
        throw employeeNotFound("Employee");
      }
      // §3.2/§8.3 — touching a compensation write needs the group's
      // write key covering the row ON TOP of employee:write: either the
      // event carries one, OR it supersedes a PENDING event that does
      // (a comp-free "correction" would otherwise silently cancel a
      // scheduled raise — the pending row drops out of the due set).
      // The pending-apply path replays under the job actor, whose
      // gates ran here.
      let supersedesCompWrite = false;
      if (input.correctsEventId !== undefined) {
        // The corrected event must belong to THIS employee — a scoped
        // editor could otherwise suppress a pending event outside
        // their scope by referencing its id (listDueLifecycleEvents
        // honors correctsEventId across the whole tenant).
        const events = await this.repo.listLifecycleEventsByEmployee(
          tx,
          employeeId,
        );
        const corrected = events.find((e) => e.id === input.correctsEventId);
        if (corrected === undefined) {
          throw employeeInvalidEvent(
            "correctsEventId must reference a lifecycle event on the same employee",
          );
        }
        const correctedPayload = (corrected.payload ?? {}) as Record<
          string,
          unknown
        >;
        const correctedChanges = (correctedPayload["changes"] ?? {}) as Record<
          string,
          unknown
        >;
        supersedesCompWrite =
          corrected.appliedAt === null &&
          (correctedPayload["compensationRecordId"] !== undefined ||
            correctedChanges["compensation"] !== undefined);
      }
      if (
        ((input.type === "promotion" && input.compensation !== undefined) ||
          supersedesCompWrite) &&
        !scopeGroupWrite(scope, "compensation", employeeId)
      ) {
        throw permissionDenied(["compensation:write"]);
      }
      if (employee.purgedAt !== null) {
        throw employeeInvalidTransition(
          "Employee",
          "record lifecycle event",
          "purged",
        );
      }
      if (employee.status === "separated" && input.type !== "rehire") {
        throw employeeInvalidEvent(
          `a separated employee records only rehire (got ${input.type})`,
        );
      }

      const pending = input.effectiveDate > today();
      const plan = await this.planEvent(tx, employee, input, actor, meta);
      if (!pending) await plan.apply(tx);
      const event = await this.repo.insertLifecycleEvent(tx, {
        employeeId,
        type: input.type,
        effectiveDate: input.effectiveDate,
        payload: {
          ...plan.payload,
          ...(input.correctsEventId === undefined
            ? {}
            : { correctsEventId: input.correctsEventId }),
        },
        reason: input.reason ?? null,
        actorId: actor.userId,
        appliedAt: pending ? null : new Date(),

        createdBy: actor.userId,
      });
      const verb = EVENT_VERB[input.type];
      // The event's employment id: bound at plan time for
      // existing-period events; rehire's lands on the payload inside
      // `apply` (the row doesn't exist until the insert). A PENDING
      // rehire has no id yet — absent is correct.
      const outboxEmploymentId =
        plan.employmentId ??
        (plan.payload["employmentId"] as string | undefined);
      // Separation's cascade: the applied reassignments live on
      // plan.payload post-apply — subscribers must see them.
      const outboxReassignments = plan.payload["reportsReassigned"] as
        { employeeId: string; toManagerId: string | null }[] | undefined;
      await this.outbox.append(tx, tenantId, {
        type: `employee.${verb}`,
        payload: {
          tenant_id: tenantId,
          employeeId,
          ...(outboxEmploymentId === undefined
            ? {}
            : { employmentId: outboxEmploymentId }),
          effectiveDate: input.effectiveDate,
          actorId: actor.userId,
          pending,
          ...(outboxReassignments === undefined
            ? {}
            : { reportsReassigned: outboxReassignments }),
        },
      });
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          `employee.${verb}`,
          "lifecycleEvent",
          event.id,
          actor,
          meta,
          {
            newValues: {
              employeeId,
              type: input.type,
              effectiveDate: input.effectiveDate,
              applied: !pending,
              ...(outboxReassignments === undefined
                ? {}
                : { reportsReassigned: outboxReassignments }),
            },
          },
        ),
      );
      return {
        item: toEventDto(
          event,
          scopeGroupRead(scope, "compensation", employeeId),
        ),
      };
    });
    await this.outbox.drainPending(tenantId).catch(() => {});
    return result;
  }

  private eventTouchesManager(input: LifecycleEventBody): boolean {
    if (input.type === "promotion" || input.type === "transfer") {
      return input.managerId !== undefined && input.managerId !== null;
    }
    if (
      input.type === "resignation" ||
      input.type === "termination" ||
      input.type === "rehire"
    ) {
      return true; // reports reassignment / new manager writes
    }
    return false;
  }

  /**
   * Per-type validation + mutation plan. The returned closure runs the
   * §3.2 mutation inside the caller's tx when the event is not pending;
   * `payload` is the canonical event-row payload (self-describing,
   * §3.4 consumers never re-query).
   */
  private async planEvent(
    tx: BusinessTx,
    employee: EmployeeRow,
    input: LifecycleEventBody,
    actor: AuthPrincipal,
    meta: EmployeeRequestMeta,
  ): Promise<{
    apply: (tx: BusinessTx) => Promise<void>;
    payload: Record<string, unknown>;
    employmentId?: string;
  }> {
    const requireActive = async (): Promise<EmploymentRow> => {
      const employment = await this.repo.findActiveEmployment(
        tx,
        employee.id,
        true,
      );
      if (employment === undefined) {
        throw employeeInvalidEvent("no active employment for this employee");
      }
      return employment;
    };
    /** §3.3 — the event binds to the employment PERIOD containing its
     *  effective date, not whatever row is `active` now: after a
     *  rehire, a backdated promotion belongs to the ended period that
     *  covered that date (its mover claims are per-row, so the current
     *  period — and the mirrors — stay untouched). */
    const requireEmploymentAt = async (
      date: string,
    ): Promise<EmploymentRow> => {
      const employment = await this.repo.findEmploymentAt(
        tx,
        employee.id,
        date,
        true,
      );
      if (employment === undefined) {
        throw employeeInvalidEvent(
          "no employment period covers the effective date",
        );
      }
      return employment;
    };

    switch (input.type) {
      case "probation": {
        const employment = await requireEmploymentAt(input.effectiveDate);
        return {
          employmentId: employment.id,
          payload: {
            employmentId: employment.id,
            changes: {
              probationEndDate: {
                from: employment.probationEndDate,
                to: input.probationEndDate,
              },
            },
          },
          apply: async (t) => {
            await this.applyEmploymentChanges(
              t,
              employee,
              employment,
              input.effectiveDate,
              { probationEndDate: input.probationEndDate },
              actor.userId,
            );
          },
        };
      }
      case "confirmation": {
        const employment = await requireEmploymentAt(input.effectiveDate);
        return {
          employmentId: employment.id,
          payload: {
            employmentId: employment.id,
            changes: {
              confirmationDate: {
                from: employment.confirmationDate,
                to: input.confirmationDate,
              },
            },
          },
          apply: async (t) => {
            await this.applyEmploymentChanges(
              t,
              employee,
              employment,
              input.effectiveDate,
              { confirmationDate: input.confirmationDate },
              actor.userId,
            );
          },
        };
      }
      case "promotion": {
        const employment = await requireEmploymentAt(input.effectiveDate);
        const fields: Record<string, string | null> = {};
        if (input.positionId !== undefined)
          fields.positionId = input.positionId;
        if (input.gradeId !== undefined) fields.gradeId = input.gradeId;
        if (input.jobTitle !== undefined) fields.jobTitle = input.jobTitle;
        if (input.managerId !== undefined) fields.managerId = input.managerId;
        const comp = input.compensation;
        if (Object.keys(fields).length === 0 && comp === undefined) {
          throw employeeInvalidEvent("promotion changes nothing");
        }
        // §2.3 — the window order is a RECORD-time invariant, not an
        // apply-time one: minting `effectiveTo <= effectiveDate` into
        // the payload would wedge a pending event (the apply guard can
        // never pass — the stored dates are fixed). Reject up front;
        // `applyCompensationWrite` keeps its own guard for the direct
        // POST path.
        if (
          comp !== undefined &&
          comp.effectiveTo !== undefined &&
          comp.effectiveTo !== null &&
          comp.effectiveTo <= input.effectiveDate
        ) {
          throw validationFailed([
            {
              path: "compensation.effectiveTo",
              message:
                "effectiveTo must be after the promotion's effectiveDate",
            },
          ]);
        }
        await this.assertOrgRefs(tx, {
          positionId: fields.positionId,
          gradeId: fields.gradeId,
        });
        if (fields.managerId) {
          await this.assertManagerValid(
            tx,
            fields.managerId,
            employee.id,
            input.effectiveDate,
          );
        }
        const changes: Record<string, { from?: unknown; to: unknown }> =
          Object.fromEntries(
            Object.entries(fields).map(([k, to]) => [
              k,
              {
                from: (employment as unknown as Record<string, unknown>)[k],
                to,
              },
            ]),
          );
        // §3.2 — MAY write a CompensationRecord (reason=promotion) in
        // the SAME tx as the state mutation. The id is pre-minted into
        // the payload now (§3.2's "+ comp ref") so a pending event's
        // reconstruction re-uses it; `changes.compensation` is the
        // pending event's durable input — `toEventDto` strips both
        // from readers without `compensation:read` on the row.
        let compensationRecordId: string | undefined;
        if (comp !== undefined) {
          compensationRecordId = comp.id ?? randomUUID();
          changes["compensation"] = {
            to: {
              id: compensationRecordId,
              amountMinor: comp.amountMinor,
              currencyCode: comp.currencyCode,
              payFrequency: comp.payFrequency,
              effectiveFrom: input.effectiveDate,
              effectiveTo: comp.effectiveTo ?? null,
            },
          };
        }
        return {
          employmentId: employment.id,
          payload: {
            employmentId: employment.id,
            changes,
            ...(compensationRecordId === undefined
              ? {}
              : { compensationRecordId }),
          },
          apply: async (t) => {
            await this.applyEmploymentChanges(
              t,
              employee,
              employment,
              input.effectiveDate,
              fields,
              actor.userId,
            );
            const current = await this.repo.findEmploymentById(
              t,
              employment.id,
            );
            // Mirrors reflect the CURRENT period only — a backdated
            // event on an ended interval mutates history, never the
            // denormalized present.
            if (current !== undefined && current.status === "active") {
              await this.syncMirrors(t, employee.id, current, actor.userId);
            }
            // The §2.3 no-overlap guard runs INSIDE this tx — a
            // retroactive promotion colliding with an existing window
            // fails the whole event loudly (the recorded rule).
            if (comp !== undefined && compensationRecordId !== undefined) {
              await this.sensitive.applyCompensationWrite(
                t,
                {
                  id: compensationRecordId,
                  employeeId: employee.id,
                  effectiveFrom: input.effectiveDate,
                  effectiveTo: comp.effectiveTo ?? null,
                  amountMinor: BigInt(comp.amountMinor),
                  currencyCode: comp.currencyCode,
                  payFrequency: comp.payFrequency,
                  reason: "promotion",
                },
                actor,
                meta,
              );
            }
          },
        };
      }
      case "transfer": {
        const employment = await requireEmploymentAt(input.effectiveDate);
        const fields: Record<string, string | null> = {};
        if (input.departmentId !== undefined)
          fields.departmentId = input.departmentId;
        if (input.locationId !== undefined)
          fields.locationId = input.locationId;
        if (input.legalEntityId !== undefined)
          fields.legalEntityId = input.legalEntityId;
        if (input.managerId !== undefined) fields.managerId = input.managerId;
        if (Object.keys(fields).length === 0) {
          throw employeeInvalidEvent("transfer changes nothing");
        }
        await this.assertOrgRefs(tx, {
          departmentId: fields.departmentId,
          locationId: fields.locationId,
          legalEntityId: fields.legalEntityId,
        });
        if (fields.managerId) {
          await this.assertManagerValid(
            tx,
            fields.managerId,
            employee.id,
            input.effectiveDate,
          );
        }
        const changes = Object.fromEntries(
          Object.entries(fields).map(([k, to]) => [
            k,
            {
              from: (employment as unknown as Record<string, unknown>)[k],
              to,
            },
          ]),
        );
        return {
          employmentId: employment.id,
          payload: { employmentId: employment.id, changes },
          apply: async (t) => {
            await this.applyEmploymentChanges(
              t,
              employee,
              employment,
              input.effectiveDate,
              fields,
              actor.userId,
            );
            const current = await this.repo.findEmploymentById(
              t,
              employment.id,
            );
            // Mirrors reflect the CURRENT period only — a backdated
            // event on an ended interval mutates history, never the
            // denormalized present.
            if (current !== undefined && current.status === "active") {
              await this.syncMirrors(t, employee.id, current, actor.userId);
            }
          },
        };
      }
      case "suspension": {
        if (employee.status !== "active") {
          throw employeeInvalidEvent(
            `suspension requires status=active (got ${employee.status})`,
          );
        }
        // Status events belong to an employment PERIOD — the mover key
        // is `$id:employee-status`, so the payload must carry which
        // period it claims (also the coherent-dating guard: you can't
        // suspend outside an employment).
        const employment = await requireEmploymentAt(input.effectiveDate);
        return {
          payload: {
            employmentId: employment.id,
            fromDate: input.fromDate ?? input.effectiveDate,
            toDate: input.toDate ?? null,
          },
          apply: async (t) => {
            // A suspension bound to an ENDED period is history for
            // that period only — the live status belongs to the
            // current employment. Same rule as syncMirrors.
            if (employment.status !== "active") return;
            await this.applyEmployeeStatus(
              t,
              employee,
              employment,
              input.effectiveDate,
              "suspended",
              actor.userId,
            );
          },
        };
      }
      case "reinstatement": {
        if (employee.status !== "suspended") {
          throw employeeInvalidEvent(
            `reinstatement returns from suspension only (got ${employee.status})`,
          );
        }
        const employment = await requireEmploymentAt(input.effectiveDate);
        if (input.suspensionEventId !== undefined) {
          const events = await this.repo.listLifecycleEventsByEmployee(
            tx,
            employee.id,
          );
          const prior = events.find(
            (e) =>
              e.id.toLowerCase() === input.suspensionEventId!.toLowerCase() &&
              e.type === "suspension",
          );
          // The link must name a suspension on the SAME bound period —
          // a reinstatement after rehire can't resurrect a suspension
          // from an ended employment.
          const priorEmploymentId = (
            prior?.payload as Record<string, unknown> | undefined
          )?.["employmentId"];
          if (prior === undefined || priorEmploymentId !== employment.id) {
            throw employeeInvalidEvent(
              "suspensionEventId does not name a suspension on this employment period",
            );
          }
        }
        return {
          payload: {
            employmentId: employment.id,
            suspensionEventId: input.suspensionEventId ?? null,
          },
          apply: async (t) => {
            if (employment.status !== "active") return;
            await this.applyEmployeeStatus(
              t,
              employee,
              employment,
              input.effectiveDate,
              "active",
              actor.userId,
            );
          },
        };
      }
      case "resignation":
      case "termination": {
        const employment = await requireActive();
        if (input.effectiveDate < employment.startDate) {
          throw employeeInvalidEvent(
            "separation cannot predate the employment's start",
          );
        }
        // The conflict gate normally lives in `separate`'s apply —
        // but a pending separation defers apply to the P2-T9 sweep
        // and conflicts would surface only then. Fail fast at record:
        // the gate evaluates the world as it stands now (apply
        // re-checks anyway — assignments may have been resolved in
        // between).
        if (input.effectiveDate > today()) {
          await this.assertSeparationUnconflicted(tx, employee, input);
        }
        if (input.type === "resignation") {
          // Termination row (voluntary class): lastWorkingDate is the
          // person's last day; the employment interval ends at
          // effectiveDate (§3.2 — they may differ, garden-leave class).
          const noticeDays =
            input.noticeDate === undefined
              ? null
              : Math.round(
                  (Date.parse(input.lastWorkingDate) -
                    Date.parse(input.noticeDate)) /
                    86_400_000,
                );
          const payload: Record<string, unknown> = {
            employmentId: employment.id,
            noticeDate: input.noticeDate ?? null,
            lastWorkingDate: input.lastWorkingDate,
            // The REQUESTED overrides — the event row is the pending
            // event's durable input; the resolved `reportsReassigned`
            // list lands only when apply runs.
            requestedReportReassignments: input.reportReassignments ?? [],
          };
          return {
            employmentId: employment.id,
            payload,
            apply: async (t) => {
              await this.separate(
                t,
                employee,
                employment,
                input,
                {
                  terminationDate: input.effectiveDate,
                  lastWorkingDate: input.lastWorkingDate,
                  reasonCode: "voluntary",
                  reason: input.reason ?? null,
                  noticePeriodDays:
                    noticeDays !== null && noticeDays >= 0 ? noticeDays : null,
                },
                actor,
                meta,
                payload,
              );
            },
          };
        }
        const payload: Record<string, unknown> = {
          employmentId: employment.id,
          reasonCode: input.reasonCode,
          lastWorkingDate: input.lastWorkingDate ?? null,
          noticePeriodDays: input.noticePeriodDays ?? null,
          requestedReportReassignments: input.reportReassignments ?? [],
        };
        return {
          employmentId: employment.id,
          payload,
          apply: async (t) => {
            await this.separate(
              t,
              employee,
              employment,
              input,
              {
                terminationDate: input.effectiveDate,
                lastWorkingDate: input.lastWorkingDate ?? input.effectiveDate,
                reasonCode: input.reasonCode,
                reason: input.reason ?? null,
                noticePeriodDays: input.noticePeriodDays ?? null,
              },
              actor,
              meta,
              payload,
            );
          },
        };
      }
      case "rehire": {
        if (employee.status !== "separated") {
          throw employeeInvalidEvent(
            `rehire requires status=separated (got ${employee.status})`,
          );
        }
        await this.assertEmployeeNumberFree(tx, input.employeeNumber);
        const managerId = input.managerId ?? null;
        if (managerId !== null) {
          await this.assertManagerValid(
            tx,
            managerId,
            employee.id,
            input.startDate,
          );
        }
        await this.assertOrgRefs(tx, {
          legalEntityId: input.legalEntityId,
          departmentId: input.departmentId,
          positionId: input.positionId,
          gradeId: input.gradeId,
          costCenterId: input.costCenterId,
          locationId: input.locationId,
        });
        const employments = await this.repo.listEmploymentsByEmployee(
          tx,
          employee.id,
        );
        // §2.1 — employment intervals never overlap: the new
        // open-ended period must not reach back into any existing one
        // (adjacency is fine — [start, end) half-open).
        const overlaps = employments.some(
          (e) => e.endDate === null || input.startDate < e.endDate,
        );
        if (overlaps) {
          throw employeeInvalidEvent(
            "rehire startDate overlaps an existing employment period",
          );
        }
        const prior = employments.at(-1);
        // `employmentId` lands in the payload inside apply — the new
        // row's id doesn't exist until the insert runs. The FULL
        // proposed employment is the pending event's durable input.
        const payload: Record<string, unknown> = {
          priorEmploymentId: prior?.id ?? null,
          employment: {
            employeeNumber: input.employeeNumber,
            legalEntityId: input.legalEntityId,
            startDate: input.startDate,
            jobTitle: input.jobTitle ?? null,
            employmentType: input.employmentType ?? null,
            employmentBasis: input.employmentBasis ?? null,
            departmentId: input.departmentId ?? null,
            positionId: input.positionId ?? null,
            gradeId: input.gradeId ?? null,
            costCenterId: input.costCenterId ?? null,
            locationId: input.locationId ?? null,
            managerId,
            probationEndDate: input.probationEndDate ?? null,
          },
        };
        return {
          payload,
          apply: async (t) => {
            const status = this.employmentStatus(input.startDate, null);
            const employment = await this.repo.insertEmployment(t, {
              employeeId: employee.id,
              legalEntityId: input.legalEntityId,
              employeeNumber: input.employeeNumber,
              employmentType: input.employmentType ?? null,
              employmentBasis: input.employmentBasis ?? null,
              startDate: input.startDate,
              probationEndDate: input.probationEndDate ?? null,
              status,
              jobTitle: input.jobTitle ?? null,
              departmentId: input.departmentId ?? null,
              positionId: input.positionId ?? null,
              gradeId: input.gradeId ?? null,
              costCenterId: input.costCenterId ?? null,
              locationId: input.locationId ?? null,
              managerId,

              createdBy: actor.userId,
            });
            payload["employmentId"] = employment.id;
            if (status === "active") {
              await this.applyEmployeeStatus(
                t,
                employee,
                employment,
                input.effectiveDate,
                "active",
                actor.userId,
              );
              await this.syncMirrors(t, employee.id, employment, actor.userId);
            }
          },
        };
      }
      // `hire` records through POST /employees — the row doesn't exist
      // for a sub-resource event yet.
      default:
        throw employeeInvalidEvent(`unsupported event type`);
    }
  }

  /** §3.2 conflict gate — a separation whose date collides with
   *  assignments naming the departing manager can't silently
   *  reinterpret the data. Current reports whose assignment postdates
   *  the date, pending assignment events that would land a reporter
   *  under them, and scheduled employments that would activate under
   *  them must all be resolved explicitly (per-report overrides here,
   *  or corrections on those rows) before the separation records.
   *  Runs at plan time (fail-fast — a pending separation's apply
   *  defers to the sweep) and again inside `separate`'s apply, where
   *  the check is authoritative against the world at apply time.
   *  Returns the reports + overrides for the cascade. */
  private async assertSeparationUnconflicted(
    tx: BusinessTx,
    employee: EmployeeRow,
    input: LifecycleEventBody & { type: "resignation" | "termination" },
  ): Promise<{
    reports: EmployeeRow[];
    overrides: Map<string, string | null>;
  }> {
    const reports = await this.repo.listDirectReports(tx, employee.id);
    const overrides = new Map(
      (input.reportReassignments ?? []).map((r) => [
        r.employeeId.toLowerCase(),
        r.toManagerId,
      ]),
    );
    const conflictingReports: {
      employeeId: string;
      assignedSince: string;
    }[] = [];
    for (const report of reports) {
      if (overrides.has(report.id.toLowerCase())) continue;
      const reportEmployment = await this.repo.findActiveEmployment(
        tx,
        report.id,
      );
      if (reportEmployment === undefined) continue;
      const reportMovers = await this.moverMap(tx, report.id);
      const assignmentStart =
        reportMovers.get(`${reportEmployment.id}:managerId`)?.effectiveDate ??
        reportEmployment.startDate;
      if (input.effectiveDate < assignmentStart) {
        conflictingReports.push({
          employeeId: report.id,
          assignedSince: assignmentStart,
        });
      }
    }
    const pendingAssignments = await this.repo.listPendingAssignmentsToManager(
      tx,
      employee.id,
      input.effectiveDate,
    );
    // A scheduled row is retargeted only when the manager in effect
    // AT its start isn't the departed — the latest unsuperseded
    // manager-change effective on/before startDate decides. A
    // retarget landing later (or already superseded) leaves the row
    // activating under the departed, so it stays a live conflict.
    const scheduledEmployments: {
      employeeId: string;
      employmentId: string;
      startDate: string;
    }[] = [];
    for (const row of await this.repo.listScheduledEmploymentsManagedBy(
      tx,
      employee.id,
      input.effectiveDate,
    )) {
      const pending = await this.repo.listPendingEventsForEmployment(
        tx,
        row.id,
      );
      const superseded = new Set(
        pending
          .map(
            (e) =>
              (e.payload as Record<string, unknown> | null)?.[
                "correctsEventId"
              ],
          )
          .filter((id): id is string => typeof id === "string"),
      );
      const retarget = pending
        .filter(
          (e) => !superseded.has(e.id) && e.effectiveDate <= row.startDate,
        )
        .filter(
          (e) =>
            (
              (e.payload as Record<string, unknown> | null)?.["changes"] as
                Record<string, unknown> | undefined
            )?.["managerId"] !== undefined,
        )
        .sort(
          (a, b) =>
            b.effectiveDate.localeCompare(a.effectiveDate) ||
            b.createdAt.getTime() - a.createdAt.getTime(),
        )[0];
      const target = (
        (retarget?.payload as Record<string, unknown> | null)?.["changes"] as
          Record<string, { to?: string | null }> | undefined
      )?.["managerId"]?.["to"];
      if (target === undefined || target === employee.id) {
        scheduledEmployments.push({
          employeeId: row.employeeId,
          employmentId: row.id,
          startDate: row.startDate,
        });
      }
    }
    if (
      conflictingReports.length > 0 ||
      pendingAssignments.length > 0 ||
      scheduledEmployments.length > 0
    ) {
      throw employeeAssignmentConflict({
        conflictingReports,
        pendingAssignments: pendingAssignments.map((e) => ({
          employeeId: e.employeeId,
          eventId: e.id,
          effectiveDate: e.effectiveDate,
        })),
        scheduledEmployments,
      });
    }
    return { reports, overrides };
  }

  /** The shared separation write (resignation + termination): the
   *  mover-math employment end + employee status, the Termination row,
   *  and the §3.2 direct-report resolution — all inside the caller's
   *  transaction. */
  private async separate(
    tx: BusinessTx,
    employee: EmployeeRow,
    employment: EmploymentRow,
    input: LifecycleEventBody & { type: "resignation" | "termination" },
    term: {
      terminationDate: string;
      lastWorkingDate: string;
      reasonCode: string;
      reason: string | null;
      noticePeriodDays: number | null;
    },
    actor: AuthPrincipal,
    meta: EmployeeRequestMeta,
    payload: Record<string, unknown>,
  ): Promise<void> {
    const { reports, overrides } = await this.assertSeparationUnconflicted(
      tx,
      employee,
      input,
    );
    await this.applyEmploymentChanges(
      tx,
      employee,
      employment,
      input.effectiveDate,
      { endDate: term.terminationDate, status: "ended" },
      actor.userId,
    );
    await this.repo.insertTermination(tx, {
      employmentId: employment.id,
      terminationDate: term.terminationDate,
      lastWorkingDate: term.lastWorkingDate,
      reasonCode: term.reasonCode,
      reason: term.reason,
      noticePeriodDays: term.noticePeriodDays,
      actorId: actor.userId,

      createdBy: actor.userId,
    });
    // `separated` is TERMINAL — it writes through the mover map, never
    // around it... except here: a backdated separation can land while a
    // newer suspension/reinstatement still owns `employee:status`, and
    // suppressing this write would strand the employee (ended
    // employment + suspended/active status → un-rehireable). Once a
    // separation exists the only status event that can ever apply
    // again is rehire — the others' record-time gates reject on
    // `separated` — so the terminal write always wins.
    await this.repo.updateEmployee(tx, employee.id, {
      status: "separated",

      updatedBy: actor.userId,
    });
    // §3.2 — active direct reports resolve in the same flow:
    // skip-level default (the departed's own manager), per-report
    // override allowed; the resolution rides the event payload.
    if (reports.length === 0) return;
    const reassignments: { employeeId: string; toManagerId: string | null }[] =
      [];
    // The tenant audit lock is tx-wide — appending inside the loop
    // would hold it while the NEXT report's employee/employment locks
    // are still being taken, and any caller holding that report's row
    // and waiting on the audit lock deadlocks the pair (leave's
    // cancel leg is exactly that caller). Collect the entries and
    // append them AFTER every report row is locked — same order, same
    // tx, one lock-order story (row locks → outbox → audit).
    const pendingAudits: AuditEntryInput[] = [];
    for (const report of reports) {
      const to = overrides.has(report.id.toLowerCase())
        ? overrides.get(report.id.toLowerCase())!
        : employee.managerId;
      const reportEmployment = await this.repo.findActiveEmployment(
        tx,
        report.id,
        true,
      );
      // Each report gets its own dated manager-change row — without it
      // the report's mover map has no record of the reassignment, and
      // a transfer backdated before the separation could rewrite a
      // manager the separation already moved. The row lands on the
      // REPORT's timeline as part of this separation's cascade.
      //
      // The effective date CLAMPS to when the assignment being removed
      // could first have existed: a backdated separation can predate
      // the report's hire OR a mid-period transfer that moved the
      // report TO the departed manager — the conflict gate above
      // already rejects those unless an explicit override resolved
      // them, so the clamp here dates only intentionally-resolved
      // rows. The lower bound is the `$id:managerId` mover on the
      // report's own timeline — the event that established the
      // current assignment (hire claims it, so the employment-start
      // floor is implied). The separation's own date is retained as
      // causal metadata.
      let reassignmentDate = input.effectiveDate;
      if (reportEmployment !== undefined) {
        const reportMovers = await this.moverMap(tx, report.id);
        const assignmentStart =
          reportMovers.get(`${reportEmployment.id}:managerId`)?.effectiveDate ??
          reportEmployment.startDate;
        if (input.effectiveDate < assignmentStart) {
          reassignmentDate = assignmentStart;
        }
      }
      if (to !== null) {
        await this.assertManagerValid(tx, to, report.id, reassignmentDate);
      }
      await this.repo.updateEmployee(tx, report.id, {
        managerId: to,
        updatedBy: actor.userId,
      });
      if (reportEmployment !== undefined) {
        await this.repo.updateEmployment(tx, reportEmployment.id, {
          managerId: to,

          updatedBy: actor.userId,
        });
        const reassignEvent = await this.repo.insertLifecycleEvent(tx, {
          employeeId: report.id,
          type: "transfer",
          effectiveDate: reassignmentDate,
          payload: {
            employmentId: reportEmployment.id,
            changes: { managerId: { from: employee.id, to } },
            causedBy: {
              type: input.type,
              employeeId: employee.id,
              effectiveDate: input.effectiveDate,
            },
          },
          reason: input.reason ?? null,
          actorId: actor.userId,
          appliedAt: new Date(),

          createdBy: actor.userId,
        });
        // Each report's manager change is a real transfer on their own
        // timeline — consumers of `employee.transferred` must see it.
        await this.outbox.append(tx, this.tenantId(), {
          type: "employee.transferred",
          payload: {
            tenant_id: this.tenantId(),
            employeeId: report.id,
            employmentId: reportEmployment.id,
            effectiveDate: reassignmentDate,
            changes: { managerId: { from: employee.id, to } },
            causedBy: {
              type: input.type,
              employeeId: employee.id,
              effectiveDate: input.effectiveDate,
            },
            actorId: actor.userId,
            pending: false,
          },
        });
        // §3.2's audit spine covers cascade writes too — each report's
        // reassignment is a real mutation on their record. Deferred
        // to after the loop per the lock-order note above.
        pendingAudits.push(
          this.auditEntry(
            "employee.transferred",
            "lifecycleEvent",
            reassignEvent.id,
            actor,
            meta,
            {
              newValues: {
                employeeId: report.id,
                employmentId: reportEmployment.id,
                effectiveDate: reassignmentDate,
                managerId: { from: employee.id, to },
                causedBy: {
                  type: input.type,
                  employeeId: employee.id,
                  effectiveDate: input.effectiveDate,
                },
              },
            },
          ),
        );
      }
      reassignments.push({ employeeId: report.id, toManagerId: to });
    }
    for (const entry of pendingAudits) {
      await this.audit.append(tx, this.tenantId(), entry);
    }
    payload["reportsReassigned"] = reassignments;
  }

  /** The ended-period writer — shared by `addEmployment` (existing
   *  employee) and `hire`'s confirmed-historical path (new employee).
   *  Lands the complete reconstruction in the caller's tx: the ended
   *  Employment row, its Termination record, and the `hire` +
   *  separation event pair marked `historical` — with outbox + audit
   *  per the §3.2 spine. `employee.status`, mirrors, and the report
   *  cascade are NEVER touched: this is reconstruction, not a
   *  transition — the live graph stays exactly as it was. */
  private async writeHistoricalEmployment(
    tx: BusinessTx,
    employee: EmployeeRow,
    input: HistoricalEmploymentBody,
    actor: AuthPrincipal,
    meta: EmployeeRequestMeta,
  ): Promise<{
    employment: EmploymentRow;
    hireEvent: LifecycleEventRow;
    separationEvent: LifecycleEventRow;
  }> {
    const tenantId = this.tenantId();
    const endDate = input.endDate;
    // Strictly in the past — a period ending today is still active
    // today; history starts yesterday.
    if (endDate >= today() || input.startDate >= endDate) {
      throw employeeInvalidEvent(
        "employment history records only ended periods — endDate must be after startDate and before today",
      );
    }
    await this.assertEmployeeNumberFree(tx, input.employeeNumber);
    // Historical refs must EXIST — liveness is irrelevant: archived
    // departments/positions and now-separated managers were live then.
    await this.assertOrgRefs(
      tx,
      {
        legalEntityId: input.legalEntityId,
        departmentId: input.departmentId,
        positionId: input.positionId,
        gradeId: input.gradeId,
        costCenterId: input.costCenterId,
        locationId: input.locationId,
      },
      { allowArchived: true },
    );
    const managerId = input.managerId ?? null;
    if (managerId !== null) {
      const mgr = await this.repo.findEmployeeById(tx, managerId);
      if (mgr === undefined) throw employeeInactiveReference("managerId");
    }
    // §2.1 — intervals never overlap ([start, end) half-open; the
    // same rule rehire enforces, extended to bounded periods).
    const employments = await this.repo.listEmploymentsByEmployee(
      tx,
      employee.id,
    );
    const overlaps = employments.some(
      (e) =>
        input.startDate < (e.endDate ?? "9999-12-31") && e.startDate < endDate,
    );
    if (overlaps) {
      throw employeeInvalidEvent("the period overlaps an existing employment");
    }
    const employment = await this.repo.insertEmployment(tx, {
      employeeId: employee.id,
      legalEntityId: input.legalEntityId,
      employeeNumber: input.employeeNumber,
      employmentType: input.employmentType ?? null,
      employmentBasis: input.employmentBasis ?? null,
      startDate: input.startDate,
      endDate,
      probationEndDate: input.probationEndDate ?? null,
      confirmationDate: input.confirmationDate ?? null,
      status: "ended",
      jobTitle: input.jobTitle ?? null,
      departmentId: input.departmentId ?? null,
      positionId: input.positionId ?? null,
      gradeId: input.gradeId ?? null,
      costCenterId: input.costCenterId ?? null,
      locationId: input.locationId ?? null,
      managerId,

      createdBy: actor.userId,
    });
    // The end-of-employment record — real intent when the caller
    // knows it, `historical-record` when the reconstruction doesn't.
    const sep = input.separation ?? {};
    const sepType = sep.type ?? "termination";
    const lastWorkingDate = sep.lastWorkingDate ?? endDate;
    const reasonCode = sep.reasonCode ?? "historical-record";
    // The last day worked must live INSIDE the period — earlier is
    // garden-leave, outside is impossible data the termination row
    // and event log would retain forever.
    if (lastWorkingDate < input.startDate || lastWorkingDate > endDate) {
      throw employeeInvalidEvent(
        "separation.lastWorkingDate must fall within the employment period",
      );
    }
    await this.repo.insertTermination(tx, {
      employmentId: employment.id,
      terminationDate: endDate,
      lastWorkingDate,
      reasonCode,
      reason: sep.reason ?? null,
      noticePeriodDays: sep.noticePeriodDays ?? null,
      actorId: actor.userId,

      createdBy: actor.userId,
    });
    // The reconstructed event pair — the log reads as complete
    // history (`historical` distinguishes reconstructed rows from
    // live-recorded ones). Both applied: the dates are past, a
    // reconstructed event is never pending.
    const hireEvent = await this.repo.insertLifecycleEvent(tx, {
      employeeId: employee.id,
      type: "hire",
      effectiveDate: input.startDate,
      payload: {
        employmentId: employment.id,
        employment,
        historical: true,
      },
      actorId: actor.userId,
      appliedAt: new Date(),

      createdBy: actor.userId,
    });
    const separationEvent = await this.repo.insertLifecycleEvent(tx, {
      employeeId: employee.id,
      type: sepType,
      effectiveDate: endDate,
      payload: {
        employmentId: employment.id,
        lastWorkingDate,
        reasonCode,
        historical: true,
      },
      actorId: actor.userId,
      appliedAt: new Date(),

      createdBy: actor.userId,
    });
    const sepVerb = EVENT_VERB[sepType];
    await this.outbox.append(tx, tenantId, {
      type: "employee.hired",
      payload: {
        tenant_id: tenantId,
        employeeId: employee.id,
        employmentId: employment.id,
        effectiveDate: input.startDate,
        actorId: actor.userId,
        historical: true,
      },
    });
    await this.outbox.append(tx, tenantId, {
      type: `employee.${sepVerb}`,
      payload: {
        tenant_id: tenantId,
        employeeId: employee.id,
        employmentId: employment.id,
        effectiveDate: endDate,
        actorId: actor.userId,
        historical: true,
      },
    });
    await this.audit.append(
      tx,
      tenantId,
      this.auditEntry(
        "employee.hired",
        "lifecycleEvent",
        hireEvent.id,
        actor,
        meta,
        {
          newValues: {
            employeeId: employee.id,
            employmentId: employment.id,
            effectiveDate: input.startDate,
            historical: true,
          },
        },
      ),
    );
    await this.audit.append(
      tx,
      tenantId,
      this.auditEntry(
        `employee.${sepVerb}`,
        "lifecycleEvent",
        separationEvent.id,
        actor,
        meta,
        {
          newValues: {
            employeeId: employee.id,
            employmentId: employment.id,
            effectiveDate: endDate,
            historical: true,
          },
        },
      ),
    );
    return { employment, hireEvent, separationEvent };
  }

  // ── §10 visibility transitions (domain profile — audit events, NOT
  //     domain events: no lifecycle_events row is ever written here) ──

  private employeeOps(
    actor: AuthPrincipal,
    scope: EmployeeScope,
  ): VisibilityDescriptor<EmployeeRow, EmployeeDto> {
    const tenantId = this.tenantId();
    return {
      entity: "Employee",
      entityType: "employee",
      auditPrefix: "employee",
      domainOwnedStatus: true,
      hardDeletePermission: "employee:hard-delete",
      find: (tx, id) => this.repo.findEmployeeById(tx, id, true),
      write: (tx, id, patch) =>
        this.repo.updateEmployeeVisibility(tx, id, patch),
      hardDelete: (tx, id) => this.repo.hardDeleteEmployee(tx, id),
      references: (tx, id) => this.employeeReferences(tx, id),
      toDto: (r) => this.employeeDto(r, scope),
      errors: {
        notFound: employeeNotFound,
        invalidTransition: employeeInvalidTransition,
        purgeReasonRequired: employeePurgeReasonRequired,
        referenced: employeeReferenced,
      },
      // §3.4 — the entity-level `employee.deleted` rides the same
      // outbox (hard delete is the only visibility transition that is
      // also a domain event).
      afterTransition: async (tx, row, verb, a) => {
        // `02` §10.1 — an edit lock goes with its record.
        if (verb === "archived" || verb === "purged" || verb === "hardDeleted")
          await withRecordTransaction(tx, (transaction) =>
            this.locks.removeLock(transaction, EMPLOYEE_RECORD_TYPE, row.id),
          );
        if (verb === "hardDeleted") {
          await this.outbox.append(tx, tenantId, {
            type: "employee.deleted",
            payload: {
              tenant_id: tenantId,
              employeeId: row.id,
              actorId: a.userId,
            },
          });
        }
      },
    };
  }

  private async employeeReferences(
    tx: BusinessTx,
    id: string,
  ): Promise<{ entity: string; count: number }[]> {
    const refs: { entity: string; count: number }[] = [];
    const counts: [Promise<number>, string][] = [
      [this.repo.countEmploymentsByEmployee(tx, id), "employment"],
      [this.repo.countLifecycleEventsByEmployee(tx, id), "lifecycleEvent"],
      [this.repo.countDirectReportsOf(tx, id), "employee"],
      [this.repo.countEmploymentsByManager(tx, id), "employment"],
      [this.repo.countDepartmentsByManager(tx, id), "department"],
      [this.repo.countUserTokensByEmployee(tx, id), "userToken"],
      [this.repo.countUserRolesScopedToManager(tx, id), "userRole"],
    ];
    for (const [query, entity] of counts) {
      const n = await query;
      if (n > 0) refs.push({ entity, count: n });
    }
    return refs;
  }

  /**
   * Row-scope pre-check for the engine-driven transitions — a bounded
   * grant's transition key only reaches rows inside its bound
   * (out-of-scope answers 404, the "not in your readable world"
   * posture). Runs in its own read tx; the engine re-finds the row in
   * its write tx — a scope change mid-request resolves against the
   * snapshot, which is the same posture the guard's flat check has.
   */
  private async assertRowKey(
    actor: AuthPrincipal,
    employeeId: string,
    key: string,
  ): Promise<EmployeeScope> {
    return this.repo.withTx(async (tx) => {
      const scope = await this.scope.resolve(tx, actor);
      if (!scopeCovers(scope, employeeId, key)) {
        throw employeeNotFound("Employee");
      }
      return scope;
    });
  }

  /** Live → Archived: `deleted_at` ONLY — `status` never moves (the
   *  two-layer rule: visibility is administrative, not business). */
  async archive(id: string, actor: AuthPrincipal, meta: EmployeeRequestMeta) {
    const scope = await this.assertRowKey(actor, id, "employee:archive");
    return visibilityArchive(
      this.visibilityEnv(),
      this.employeeOps(actor, scope),
      id,
      actor,
      meta,
    );
  }

  async purge(
    id: string,
    reason: string,
    actor: AuthPrincipal,
    meta: EmployeeRequestMeta,
  ) {
    const scope = await this.assertRowKey(actor, id, "employee:purge");
    return visibilityPurge(
      this.visibilityEnv(),
      this.employeeOps(actor, scope),
      id,
      reason,
      actor,
      meta,
    );
  }

  /** Archived → cleared `deleted_at` ONLY — the row returns with its
   *  prior `status` intact; nothing writes it. */
  async restore(id: string, actor: AuthPrincipal, meta: EmployeeRequestMeta) {
    const scope = await this.assertRowKey(actor, id, "employee:restore");
    const r = await visibilityRestoreRows(
      this.visibilityEnv(),
      this.employeeOps(actor, scope),
      [id],
      undefined,
      actor,
      meta,
    );
    return { item: r.items[0]! };
  }

  /** Bulk restore on the domain profile — `{ids}` only, no status
   *  prompt (status is domain-owned). */
  async restoreBulk(
    ids: string[],
    actor: AuthPrincipal,
    meta: EmployeeRequestMeta,
  ) {
    // Every id must sit inside a `employee:restore`-covering bound —
    // one out-of-scope id 404s the whole bulk call (the honest read:
    // partial restores would leak which ids exist).
    const scope = await this.repo.withTx(async (tx) => {
      const scope = await this.scope.resolve(tx, actor);
      for (const id of ids) {
        if (!scopeCovers(scope, id, "employee:restore")) {
          throw employeeNotFound("Employee");
        }
      }
      return scope;
    });
    return visibilityRestoreRows(
      this.visibilityEnv(),
      this.employeeOps(actor, scope),
      ids,
      undefined,
      actor,
      meta,
    );
  }

  /** §10's unpurge is a `system-administrator` ROLE gate — roles are
   *  not grants, so no scope bound applies. */
  async unpurge(id: string, actor: AuthPrincipal, meta: EmployeeRequestMeta) {
    const scope = await this.repo.withTx((tx) => this.scope.resolve(tx, actor));
    return visibilityUnpurge(
      this.visibilityEnv(),
      this.employeeOps(actor, scope),
      id,
      actor,
      meta,
    );
  }

  async hardDelete(
    id: string,
    actor: AuthPrincipal,
    meta: EmployeeRequestMeta,
  ) {
    // §10's OR-gate: creator | `employee:hard-delete` | sysadmin role.
    // Scope bounds the GRANT path only — creator is an attribute and
    // sysadmin is a role; neither is a scoped grant. An out-of-scope
    // row stays invisible (404); a readable row denied by the gate is
    // PERMISSION_DENIED (the unpurge precedent — privilege gates
    // answer 403, scope misses 404).
    const scope = await this.repo.withTx(async (tx) => {
      const scope = await this.scope.resolve(tx, actor);
      const employee = await this.repo.findEmployeeById(tx, id);
      const privileged =
        actor.roles.has(SEED_SYSADMIN_ROLE_KEY) ||
        employee?.createdBy === actor.userId;
      if (privileged) return scope;
      if (employee === undefined) throw employeeNotFound("Employee");
      this.assertRowReadable(scope, id);
      if (!scopeCovers(scope, id, "employee:hard-delete")) {
        throw permissionDenied(["employee:hard-delete"]);
      }
      return scope;
    });
    const result = await visibilityHardDelete(
      this.visibilityEnv(),
      this.employeeOps(actor, scope),
      id,
      actor,
      meta,
    );
    await this.outbox.drainPending(this.tenantId()).catch(() => {});
    return result;
  }

  // ── P2-T9 — the §3.3 pending-apply sweep + the §7 import write path ─

  /** The sweep's apply principal. adr/0009 attributes the job's
   *  mutations to the tenant automation principal; the recorder stays
   *  durable on `lifecycle_events.actor_id` and in the outbox payload. */
  private jobActor(): AuthPrincipal {
    return {
      userId: SYSTEM_PRINCIPAL_ID as UserId,
      accountId: SYSTEM_PRINCIPAL_ID,
      tenantSessionId: SYSTEM_PRINCIPAL_ID as SessionId,
      platformSessionId: SYSTEM_PRINCIPAL_ID,
      tenantId: this.tenantId() as TenantId,
      user: {
        email: "",
        displayName: "scheduled job",
        status: "active",
        emailVerified: false,
        mfaEnabled: false,
        passwordChangeRequired: false,
      },
      permissions: new Set(),
      roles: new Set(),
      scope: { grants: [] },
    };
  }

  /**
   * §3.3's sweep (the `lifecycle.apply-pending` consumer): due events
   * apply through the SAME `planEvent` machinery `recordEvent` uses —
   * never a parallel write path, so latest-mover rules bind identically.
   * Each event is its own tx (one event's failure rolls back only
   * itself — a bad row doesn't wedge the queue); `applied_at` marking
   * rides the recorded `UPDATE (applied_at)` column grant on lifecycle_events.applied_at.
   * The record-time outbox row already emitted `employee.<verb>`
   * (pending:true) — apply writes the audit pair, not a second
   * emission (§3.4: one event, one outbox row).
   */
  async applyPendingLifecycleEvents(meta: EmployeeRequestMeta): Promise<{
    applied: number;
    failed: number;
    errors: { eventId: string; error: string }[];
  }> {
    const tenantId = this.tenantId();
    const due = await this.repo.withTx((tx) =>
      this.repo.listDueLifecycleEvents(tx, today()),
    );
    const errors: { eventId: string; error: string }[] = [];
    let applied = 0;
    for (const event of due) {
      try {
        let frozen = false;
        await this.repo.withTx(async (tx) => {
          const employee = await this.repo.findEmployeeById(
            tx,
            event.employeeId,
            true,
          );
          if (employee === undefined) throw employeeNotFound("Employee");
          // §10 — recordEvent refuses events on a purged row; the
          // sweep honors the same freeze under the row lock: a purge
          // landing between record and due-date must not let the
          // pending event still mutate (a scheduled raise can't close
          // a comp window on a frozen record). The event stays pending
          // — SKIPPED, not failed: a frozen row is deferred intent,
          // and counting it failed wedges the consumer's retry loop on
          // an event that can never succeed (the sysadmin unpurge path
          // lets it land on a later sweep).
          if (employee.purgedAt !== null) {
            frozen = true;
            return;
          }
          const actor = this.jobActor();
          const input = this.eventToInput(event);
          const plan = await this.planEvent(tx, employee, input, actor, meta);
          await plan.apply(tx);
          const appliedAt = new Date();
          await this.repo.markLifecycleEventApplied(tx, event.id, appliedAt);
          await this.audit.append(
            tx,
            tenantId,
            this.auditEntry(
              `employee.${EVENT_VERB[event.type as LifecycleEventType]}`,
              "lifecycleEvent",
              event.id,
              actor,
              meta,
              {
                newValues: {
                  employeeId: employee.id,
                  type: event.type,
                  effectiveDate: event.effectiveDate,
                  applied: true,
                  appliedAt: appliedAt.toISOString(),
                },
              },
            ),
          );
          // A pending separation fired its outbox event at RECORD
          // time — requests filed during the notice period would
          // escape the §8.3 cascade. Emit the applied-time event so
          // the same consumer path catches them (`applied: true`
          // marks the second emission; handlers stay idempotent —
          // nothing open cancels to nothing).
          const verb = EVENT_VERB[event.type as LifecycleEventType];
          if (verb === "resigned" || verb === "terminated") {
            // Same payload contract recordEvent's immediate emission
            // carries — subscribers can't tell the emissions apart:
            // the applied run resolves employmentId + the report
            // reassignments the same way (plan.payload post-apply).
            const outboxEmploymentId =
              plan.employmentId ??
              (plan.payload["employmentId"] as string | undefined);
            const outboxReassignments = plan.payload["reportsReassigned"] as
              { employeeId: string; toManagerId: string | null }[] | undefined;
            await this.outbox.append(tx, tenantId, {
              type: `employee.${verb}`,
              payload: {
                tenant_id: tenantId,
                employeeId: employee.id,
                ...(outboxEmploymentId === undefined
                  ? {}
                  : { employmentId: outboxEmploymentId }),
                effectiveDate: event.effectiveDate,
                actorId: event.actorId,
                pending: false,
                applied: true,
                ...(outboxReassignments === undefined
                  ? {}
                  : { reportsReassigned: outboxReassignments }),
              },
            });
          }
        });
        if (frozen) continue;
        applied += 1;
      } catch (err) {
        errors.push({
          eventId: event.id,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    await this.outbox.drainPending(tenantId).catch(() => {});
    // `errors` caps at 20 — the job row's finding surface is a digest,
    // not a log; the event rows themselves remain pending for retry.
    return { applied, failed: errors.length, errors: errors.slice(0, 20) };
  }

  /** The stored payload is "the pending event's durable input" (the
   *  record-time comment at plan) — per type it reconstructs exactly
   *  the `LifecycleEventBody` the recorder sent. */
  private eventToInput(event: LifecycleEventRow): LifecycleEventBody {
    const payload = (event.payload ?? {}) as Record<string, unknown>;
    const changes = (payload["changes"] ?? {}) as Record<
      string,
      { to?: unknown }
    >;
    const base = {
      effectiveDate: event.effectiveDate,
      ...(event.reason === null ? {} : { reason: event.reason }),
      ...(payload["correctsEventId"] === undefined
        ? {}
        : { correctsEventId: payload["correctsEventId"] as string }),
    };
    const to = (k: string): unknown => changes[k]?.to;
    const fields = (...keys: string[]): Record<string, unknown> =>
      Object.fromEntries(
        keys.filter((k) => to(k) !== undefined).map((k) => [k, to(k)]),
      );
    const reassignments = payload["requestedReportReassignments"] as
      { employeeId: string; toManagerId: string | null }[] | undefined;
    switch (event.type) {
      case "probation":
        return {
          type: "probation",
          ...base,
          probationEndDate: to("probationEndDate") as string,
        };
      case "confirmation":
        return {
          type: "confirmation",
          ...base,
          confirmationDate: to("confirmationDate") as string,
        };
      case "promotion": {
        // §3.2's comp block is the pending apply's durable input —
        // `changes.compensation.to` round-trips the pre-minted record
        // id so the apply writes THE ref the payload already named.
        const comp = changes["compensation"]?.to as
          | {
              id?: string;
              amountMinor: string;
              currencyCode: string;
              payFrequency: "hourly" | "monthly" | "annual";
              effectiveTo?: string | null;
            }
          | undefined;
        return {
          type: "promotion",
          ...base,
          ...(fields("positionId", "gradeId", "jobTitle", "managerId") as {
            positionId?: string | null;
            gradeId?: string | null;
            jobTitle?: string;
            managerId?: string | null;
          }),
          ...(comp === undefined
            ? {}
            : {
                compensation: {
                  ...(comp.id === undefined ? {} : { id: comp.id }),
                  amountMinor: comp.amountMinor,
                  currencyCode: comp.currencyCode,
                  payFrequency: comp.payFrequency,
                  effectiveTo: comp.effectiveTo ?? undefined,
                },
              }),
        };
      }
      case "transfer":
        return {
          type: "transfer",
          ...base,
          ...(fields(
            "departmentId",
            "locationId",
            "legalEntityId",
            "managerId",
          ) as {
            departmentId?: string | null;
            locationId?: string | null;
            legalEntityId?: string;
            managerId?: string | null;
          }),
        };
      case "suspension":
        return {
          type: "suspension",
          ...base,
          fromDate: payload["fromDate"] as string,
          toDate: (payload["toDate"] ?? null) as string | null,
        };
      case "reinstatement":
        return {
          type: "reinstatement",
          ...base,
          ...(payload["suspensionEventId"] === null ||
          payload["suspensionEventId"] === undefined
            ? {}
            : { suspensionEventId: payload["suspensionEventId"] as string }),
        };
      case "resignation":
        return {
          type: "resignation",
          ...base,
          ...(payload["noticeDate"] === null ||
          payload["noticeDate"] === undefined
            ? {}
            : { noticeDate: payload["noticeDate"] as string }),
          lastWorkingDate: payload["lastWorkingDate"] as string,
          ...(reassignments === undefined
            ? {}
            : { reportReassignments: reassignments }),
        };
      case "termination":
        return {
          type: "termination",
          ...base,
          reasonCode: payload["reasonCode"] as string,
          ...(payload["lastWorkingDate"] === null ||
          payload["lastWorkingDate"] === undefined
            ? {}
            : { lastWorkingDate: payload["lastWorkingDate"] as string }),
          ...(payload["noticePeriodDays"] === null ||
          payload["noticePeriodDays"] === undefined
            ? {}
            : { noticePeriodDays: payload["noticePeriodDays"] as number }),
          ...(reassignments === undefined
            ? {}
            : { reportReassignments: reassignments }),
        };
      case "rehire": {
        const emp = (payload["employment"] ?? {}) as Record<string, unknown>;
        return {
          type: "rehire",
          ...base,
          employeeNumber: emp["employeeNumber"] as string,
          legalEntityId: emp["legalEntityId"] as string,
          startDate: emp["startDate"] as string,
          ...(emp["jobTitle"] === null || emp["jobTitle"] === undefined
            ? {}
            : { jobTitle: emp["jobTitle"] as string }),
          employmentType: emp["employmentType"] as string | null,
          employmentBasis: emp["employmentBasis"] as string | null,
          departmentId: emp["departmentId"] as string | null,
          positionId: emp["positionId"] as string | null,
          gradeId: emp["gradeId"] as string | null,
          costCenterId: emp["costCenterId"] as string | null,
          locationId: emp["locationId"] as string | null,
          managerId: emp["managerId"] as string | null,
          probationEndDate: emp["probationEndDate"] as string | null,
        };
      }
      default:
        throw employeeInvalidEvent(
          `unsupported pending event type '${event.type}'`,
        );
    }
  }

  /**
   * §7.4's sendInvite composition (P2-T9): User + UserToken +
   * `employee.user_id` INSIDE the row's tx — the AuthRepository's
   * tx-parameterized seam makes the invite atomic with the hire (a
   * nested `withTenant` would be a second connection = non-atomic).
   * P1-T5's WELCOME_MAILER posture stands — the token mints and the
   * issuance audits; delivery is the mailer's job (noop in Phase 2).
   * An already-`active` account binds without a fresh invite (the link
   * is the flag's intent); `disabled` is a row error.
   */
  private async issueImportInvite(
    tx: BusinessTx,
    employeeId: string,
    input: HireBody,
    actor: AuthPrincipal,
    meta: EmployeeRequestMeta,
  ): Promise<void> {
    const tenantId = this.tenantId();
    const email = input.workEmail;
    if (email === undefined || email === null || email.trim() === "") {
      throw employeeInvalidEvent(
        "sendInvite requires workEmail — the invite targets an account",
      );
    }
    const normalized = email.trim().toLowerCase();
    const existingUser = await this.authRepo.findUserByNormalizedEmailInTx(
      tx,
      normalized,
    );
    let userId: string;
    if (existingUser !== undefined) {
      if (existingUser.status === "disabled") {
        throw employeeInvalidEvent(
          "sendInvite: the workEmail's user account is disabled",
        );
      }
      await this.assertLinkable(tx, existingUser.id, employeeId);
      userId = existingUser.id;
    } else {
      // adr/0008: an invited principal carries no credential — the
      // invitee creates or links their global Account at acceptance.
      const user = await this.authRepo.insertUserInTx(tx, {
        email,
        normalizedEmail: normalized,
        displayName: `${input.firstName} ${input.lastName}`.trim(),
        status: "invited",
        createdBy: actor.userId,
      });
      userId = user.id;
    }
    try {
      await this.repo.updateEmployee(tx, employeeId, {
        userId,
        updatedBy: actor.userId,
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw employeeUserLinked();
      throw error;
    }
    if (existingUser !== undefined && existingUser.status !== "invited") {
      return; // already-active account — the bind satisfies the flag
    }
    await this.authRepo.revokePendingUserTokensInTx(
      tx,
      userId,
      new Date(),
      actor.userId,
    );
    const raw = this.tokens.mintInviteToken(tenantId);
    await this.authRepo.insertUserTokenInTx(tx, {
      userId,
      email: normalized,
      type: "invite",
      tokenHash: this.tokens.hashToken(raw),
      expiresAt: new Date(Date.now() + IMPORT_INVITE_TTL_MS),
      invitedBy: actor.userId,
      createdBy: actor.userId,
      employeeId,
    });
    await this.audit.append(
      tx,
      tenantId,
      this.auditEntry("user.invite.issue", "userToken", userId, actor, meta, {
        changedFields: ["status"],
        newValues: {
          email: normalized,
          type: "invite",
          status: "pending",
          employeeId,
          via: "import",
        },
      }),
    );
  }

  /**
   * The import's UPDATE half (§7.3): matched rows patch through this
   * path — `employee:import`-scoped (the seeded key IS the row-write
   * grant; a bound import grant reaches only in-bound rows), person
   * fields diff like `update()` (empty cell never clears — absent keys
   * only), and the employment half writes the ACTIVE employment then
   * re-syncs the mirrors (the mirrors are projections, never written
   * directly). Org refs + the manager DAG check bind exactly as the
   * request path — an import is not a bypass.
   */
  async applyImportUpdate(
    employeeId: string,
    patch: {
      person: Partial<
        Pick<
          UpdateEmployeePatch,
          | "firstName"
          | "middleName"
          | "lastName"
          | "preferredName"
          | "workEmail"
          | "phone"
          | "personalEmail"
          | "dateOfBirth"
          | "workScheduleId"
          | "holidayCalendarId"
        >
      >;
      employment: Partial<
        Pick<
          UpdateEmploymentPatch,
          | "employeeNumber"
          | "employmentType"
          | "employmentBasis"
          | "startDate"
          | "endDate"
          | "probationEndDate"
          | "confirmationDate"
          | "jobTitle"
          | "legalEntityId"
          | "departmentId"
          | "positionId"
          | "gradeId"
          | "costCenterId"
          | "locationId"
          | "managerId"
        >
      >;
      /** §7.2's address.* columns — a PARTIAL patch merged onto the
       *  existing 'home' row inside the same tx (empty cell never
       *  clears; §2.2 one-row-per-type). */
      address?: Partial<AddressBody>;
      /** The employment period the row's employeeNumber anchored —
       *  when employment fields are present the write tx verifies the
       *  anchor still IS the active period (a rehire between validate
       *  and execute must not redirect the patch). */
      employmentPeriodId?: string;
      importJobId: string;
    },
    actor: AuthPrincipal,
    meta: EmployeeRequestMeta,
  ): Promise<{ changed: boolean }> {
    const tenantId = this.tenantId();
    const result = await this.repo.withTx(async (tx) => {
      const existing = await this.repo.findEmployeeById(tx, employeeId, true);
      if (existing === undefined) throw employeeNotFound("Employee");
      const scope = await this.scope.resolve(tx, actor);
      if (!scopeCovers(scope, employeeId, "employee:import")) {
        throw permissionDenied(["employee:import"]);
      }
      const touchesIdentity =
        patch.person.personalEmail !== undefined ||
        patch.person.dateOfBirth !== undefined ||
        patch.address !== undefined;
      if (touchesIdentity && !scopeGroupWrite(scope, "identity", employeeId)) {
        throw permissionDenied(["identity:write"]);
      }
      if (existing.purgedAt !== null) {
        throw employeeInvalidTransition("Employee", "import update", "purged");
      }

      // Employment half first — mirrors re-sync off the written row.
      const employmentChanged: Record<string, { from: unknown; to: unknown }> =
        {};
      let mirrorRow: EmployeeRow = existing;
      if (Object.keys(patch.employment).length > 0) {
        const employment = await this.repo.findActiveEmployment(
          tx,
          employeeId,
          true,
        );
        if (employment === undefined) {
          throw employeeInvalidEvent(
            "import row carries employment fields but the employee has no active employment",
          );
        }
        // stale-period fence: a number-anchored row names one period;
        // if a rehire made it non-active since validate, the patch must
        // not redirect onto the new period.
        if (
          patch.employmentPeriodId !== undefined &&
          employment.id !== patch.employmentPeriodId
        ) {
          throw employeeInvalidEvent(
            "import row's employeeNumber anchored an employment period that is no longer active (stale-period) — re-validate and retry",
          );
        }
        if (
          patch.employment.managerId !== undefined &&
          patch.employment.managerId !== null
        ) {
          await this.repo.acquireManagerLock(tx);
          await this.assertManagerValid(
            tx,
            patch.employment.managerId,
            employeeId,
            today(),
          );
        }
        await this.assertOrgRefs(tx, {
          legalEntityId: patch.employment.legalEntityId,
          departmentId: patch.employment.departmentId,
          positionId: patch.employment.positionId,
          gradeId: patch.employment.gradeId,
          costCenterId: patch.employment.costCenterId,
          locationId: patch.employment.locationId,
        });
        const empWrite: UpdateEmploymentPatch = {};
        // Anchors (employeeNumber) and lifecycle dates are EXCLUDED —
        // an import update never renumbers or rewrites history.
        const empFields = [
          "employmentType",
          "employmentBasis",
          "jobTitle",
          "legalEntityId",
          "departmentId",
          "positionId",
          "gradeId",
          "costCenterId",
          "locationId",
          "managerId",
        ] as const;
        const empExisting = employment as unknown as Record<string, unknown>;
        for (const f of empFields) {
          const to = patch.employment[f];
          if (to === undefined) continue;
          const from = empExisting[f];
          if (from === to) continue;
          (empWrite as Record<string, unknown>)[f] = to;
          employmentChanged[f] = { from, to };
        }
        if (Object.keys(empWrite).length > 0) {
          let written;
          try {
            written = await this.repo.updateEmployment(tx, employment.id, {
              ...empWrite,
              updatedBy: actor.userId,
            });
          } catch (error) {
            if (isUniqueViolation(error)) {
              throw employeeNumberTaken(
                String(patch.employment.employeeNumber ?? ""),
              );
            }
            throw error;
          }
          if (written !== undefined) {
            mirrorRow = await this.syncMirrors(
              tx,
              employeeId,
              written,
              actor.userId,
            );
          }
        }
      }

      // Person half — same diff discipline as update().
      const personChanged: Record<string, { from: unknown; to: unknown }> = {};
      const write: UpdateEmployeePatch = {};
      const personFields = [
        "firstName",
        "middleName",
        "lastName",
        "preferredName",
        "workEmail",
        "phone",
        "personalEmail",
        "dateOfBirth",
        "workScheduleId",
        "holidayCalendarId",
      ] as const;
      const personExisting = mirrorRow as unknown as Record<string, unknown>;
      for (const f of personFields) {
        const to = patch.person[f];
        if (to === undefined) continue;
        const from = personExisting[f];
        if (from === to) continue;
        (write as Record<string, unknown>)[f] = to;
        personChanged[f] = { from, to };
      }
      if (Object.keys(write).length > 0) {
        await this.repo.updateEmployee(tx, employeeId, {
          ...write,
          updatedBy: actor.userId,
        });
      }

      const changed: Record<string, { from: unknown; to: unknown }> = {
        ...employmentChanged,
        ...personChanged,
      };
      if (patch.address !== undefined) {
        // Merge — absent cells keep the existing 'home' row's values
        // (empty cell never clears). The write + audit/outbox fire only
        // on a REAL diff — but the verdict returned to the caller is
        // unconditional (see below): an actor holding identity:write
        // without identity read must not learn whether stored values
        // matched via updated-vs-skipped, so the summary can't see the
        // difference between "wrote" and "already equal".
        const home = (
          await this.repo.listAddressesByEmployee(tx, employeeId)
        ).find((a) => a.type === "home");
        const merged: AddressBody = {
          line1: patch.address.line1 ?? home?.line1 ?? "",
          line2: patch.address.line2 ?? home?.line2 ?? null,
          city: patch.address.city ?? home?.city ?? null,
          state: patch.address.state ?? home?.state ?? null,
          postalCode: patch.address.postalCode ?? home?.postalCode ?? null,
          country: patch.address.country ?? home?.country ?? null,
        };
        const differs =
          home === undefined ||
          merged.line1 !== home.line1 ||
          merged.line2 !== home.line2 ||
          merged.city !== home.city ||
          merged.state !== home.state ||
          merged.postalCode !== home.postalCode ||
          merged.country !== home.country;
        if (differs) {
          await validateAddressWriteShape(this.repo, tx, merged, "address");
          await this.repo.upsertAddress(
            tx,
            employeeId,
            "home",
            merged,
            actor.userId,
          );
          // The employee's rowversion covers its addresses: an import that
          // moved only the address must still make open edits stale.
          if (Object.keys(write).length === 0) {
            await this.repo.updateEmployee(tx, employeeId, {
              updatedBy: actor.userId,
            });
          }
          changed["address"] = {
            from:
              home === undefined
                ? undefined
                : {
                    line1: home.line1,
                    line2: home.line2,
                    city: home.city,
                    state: home.state,
                    postalCode: home.postalCode,
                    country: home.country,
                  },
            to: merged,
          };
        }
      }
      const changedFields = Object.keys(changed);
      if (changedFields.length === 0) {
        // Nothing wrote — but a supplied address patch still reports
        // `changed` to the caller so the import summary's verdict
        // can't reveal whether stored (restricted-read) values
        // matched. No audit/outbox fires: nothing actually changed.
        return { changed: patch.address !== undefined };
      }
      await this.outbox.append(tx, tenantId, {
        type: "employee.updated",
        payload: {
          tenant_id: tenantId,
          employeeId,
          changedFields,
          actorId: actor.userId,
          via: "import",
          importJobId: patch.importJobId,
        },
      });
      await this.audit.append(
        tx,
        tenantId,
        this.auditEntry(
          "employee.updated",
          "employee",
          employeeId,
          actor,
          meta,
          {
            changedFields,
            previousValues: Object.fromEntries(
              Object.entries(changed).map(([k, v]) => [k, v.from]),
            ),
            newValues: {
              ...Object.fromEntries(
                Object.entries(changed).map(([k, v]) => [k, v.to]),
              ),
              via: "import",
              importJobId: patch.importJobId,
            },
          },
        ),
      );
      return { changed: true };
    });
    await this.outbox.drainPending(tenantId).catch(() => {});
    return result;
  }
}

const IMPORT_INVITE_TTL_MS = 72 * 60 * 60 * 1000;
