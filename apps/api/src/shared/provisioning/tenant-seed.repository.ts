import { Inject, Injectable } from "@nestjs/common";
import {
  deleteLeaveTypes,
  ensureBuiltInWorkflowGraph,
  deleteNotificationTemplates,
  deleteQualificationTypes,
  ensureLeaveType,
  ensureLookupDataList,
  ensureLookupDataValue,
  ensureNotificationTemplate,
  ensureSecurityPolicy,
  ensureRolePermission,
  ensureTenantSetting,
  ensureUserRole,
  findCostCenterByCode,
  findDepartmentByCode,
  findGradeByName,
  findHolidayCalendarByName,
  findLegalEntityByCode,
  findLocationByCode,
  findPermissionByKey,
  ensureQualificationType,
  findArchivedMergedQualificationTypeByNormalized,
  findQualificationTypeById,
  findRoleByKey,
  findUserById,
  findUserByNormalizedEmail,
  findUserByRoleKey,
  findWorkScheduleByName,
  holidayExists,
  insertCostCenter,
  insertDepartment,
  insertGrade,
  insertHoliday,
  insertHolidayCalendar,
  insertLegalEntity,
  insertLocation,
  insertPermission,
  insertPosition,
  insertRole,
  insertUser,
  insertUserToken,
  insertWorkSchedule,
  lockUserById,
  normalizeCatalogName,
  positionExists,
  revokePendingUserTokens,
  SEED_ADMIN_ROLE_KEY,
  SEED_SYSADMIN_ROLE_KEY,
  SEED_DEMO_EMPLOYEES,
  SEED_DEMO_LIFECYCLE_EVENTS,
  SEED_DEMO_ORG,
  SEED_QUALIFICATION_TYPES,
  SEED_LEAVE_TYPES,
  SEED_LOOKUP_DATA_LISTS,
  SEED_LEAVE_YEAR_START,
  SEED_LEAVE_YEAR_START_KEY,
  SEED_NOTIFICATION_TEMPLATES,
  findEmployeeById,
  findEmploymentByEmployeeNumber,
  findEmploymentById,
  findPositionByCode,
  insertEmployee,
  insertEmployment,
  insertLifecycleEvent,
  lifecycleEventExists,
  updateEmployee,
  updateEmployment,
  SEED_SECURITY_POLICY,
  SEED_PERMISSIONS,
  SEED_ROLE_PERMISSIONS,
  SEED_ROLES,
  SYSTEM_PRINCIPAL_ID,
  type UserRow,
} from "@myofficehrm/db-business";

import { AuthTokenService } from "../auth/auth.tokens.js";
import { AuditWriter } from "../audit/audit-writer.js";
import {
  TENANT_EXECUTOR,
  type BusinessTx,
  type TenantExecutor,
} from "../db/tenant-executor.js";

/** Same 72h window as the T4 invite flow (platform/auth keeps its own). */
const INVITE_TTL_HOURS = 72;

export interface SeedAdminSpec {
  email: string;
  normalizedEmail: string;
  displayName: string;
}

export interface SeedResult {
  adminUserId: string;
  /** Raw invite token issued this call — never stored, response-only. */
  inviteToken?: string;
  inviteExpiresAt?: Date;
}

/**
 * The business-side half of tenant provisioning (P1-T5) — the `seed`
 * step's data path and the invite-token issuance the finalize path
 * reuses. Lives in `shared/` for the same reason `AuthRepository` does:
 * the provisioner's catalog half cannot import `@myofficehrm/db-business`
 * (AGENTS.md matrix) and no business bucket may reach the platform
 * executor — `shared/` is the only edge that can run `withTenant()` on
 * a tenant id carried by a job instead of a request (adr/0007 cond 11's
 * explicit `withTenant(tenantId, …)` form).
 *
 * Every method is idempotent under the ledger's claim semantics: a
 * claimed-but-killed step re-executes completely, so each write is
 * find-then-insert or an `ensure*` upsert — never a blind second insert.
 */
@Injectable()
export class TenantSeedRepository {
  constructor(
    @Inject(TENANT_EXECUTOR) private readonly executor: TenantExecutor,
    @Inject(AuthTokenService) private readonly tokens: AuthTokenService,
    @Inject(AuditWriter) private readonly audit: AuditWriter,
  ) {}

  /**
   * The `seed` step body — ONE `withTenant` transaction writing the
   * canonical business rows (spec 03 §2 seed step):
   *   1. SEED_ROLES + SEED_PERMISSIONS + grants (`resource:action`, 07 §2)
   *   2. the SecurityPolicy singleton (SEED_SECURITY_POLICY)
   *   3. the initial admin principal — `invited`, NO Account and no
   *      credential (adr/0008): the admin creates or links their global
   *      Account at invite acceptance, which also writes the membership
   *      index row
   *   4. an `invite` UserToken — sha256 at rest; the raw value returns to
   *      the orchestrator for the provision response (the delivery seam
   *      until a real mailer exists) — never for a log line.
   * Re-run on an already-seeded tenant is a no-op except the invite,
   * which re-issues (revoke+mint) so the caller always holds a live
   * token while the admin stays `invited`.
   */
  async seedTenant(tenantId: string, spec: SeedAdminSpec): Promise<SeedResult> {
    return this.executor.withTenant(tenantId, async (tx) => {
      // 0. The tenant's system-job principal comes FIRST (adr/0009):
      // every seed row below can honestly stamp its actor, and the row's
      // own `created_by` self-reference is the bootstrap exception the
      // NO ACTION self-FK permits inside one INSERT.
      const systemPrincipal = await findUserById(tx, SYSTEM_PRINCIPAL_ID);
      if (systemPrincipal === undefined) {
        await insertUser(tx, tenantId, {
          id: SYSTEM_PRINCIPAL_ID,
          userType: "system_job",
          platformUserId: null,
          isVisible: false,
          email: null,
          normalizedEmail: null,
          displayName: "System Job",
          status: "active",
          createdBy: SYSTEM_PRINCIPAL_ID,
        });
      }

      // 1. Canonical RBAC (07 §2 — resource:action keys).
      const roleIds = new Map<string, string>();
      for (const role of SEED_ROLES) {
        const row =
          (await findRoleByKey(tx, role.key)) ??
          (await insertRole(tx, tenantId, {
            ...role,
            createdBy: SYSTEM_PRINCIPAL_ID,
          }));
        roleIds.set(role.key, row.id);
      }
      for (const key of SEED_PERMISSIONS) {
        const perm =
          (await findPermissionByKey(tx, key)) ??
          (await insertPermission(tx, tenantId, {
            key,
            createdBy: SYSTEM_PRINCIPAL_ID,
          }));
        for (const [roleKey, keys] of Object.entries(SEED_ROLE_PERMISSIONS)) {
          if (!keys.includes(key)) continue;
          const roleId = roleIds.get(roleKey);
          if (roleId !== undefined) {
            await ensureRolePermission(tx, tenantId, {
              roleId,
              permissionId: perm.id,
              createdBy: SYSTEM_PRINCIPAL_ID,
            });
          }
        }
      }

      // 2. The tenant SecurityPolicy singleton (the ENTRY policy —
      //    adr/0008; the credential policy is platform-owned).
      await ensureSecurityPolicy(tx, tenantId, {
        ...SEED_SECURITY_POLICY,
        allowedMfaMethods: [...SEED_SECURITY_POLICY.allowedMfaMethods],
        createdBy: SYSTEM_PRINCIPAL_ID,
      });

      // 2b. The qualification-type catalog's canon starter vocabulary
      //     (employee-core §6, catalog pattern — all is_default, system-
      //     created; `skills` stays EMPTY — there is no canon skill
      //     vocabulary). Idempotent: the live partial unique converges
      //     re-runs; a tenant that ARCHIVED a vocab row keeps it
      //     archived (the ensure targets live rows only — re-insert
      //     after archive would create a fresh live row, which is the
      //     documented archive-releases-namespace semantics). A starter
      //     type the tenant MERGED is different: its name is a live
      //     redirect tombstone, not free namespace — re-seeding it
      //     would mint a fresh live row that shadows the redirect
      //     (resolve picks the live row — the merge silently undoes).
      //     Skip names whose archived-merged tombstone still resolves
      //     to a live target; a dead target frees the name again.
      for (const name of SEED_QUALIFICATION_TYPES) {
        const tombstone = await findArchivedMergedQualificationTypeByNormalized(
          tx,
          normalizeCatalogName(name),
        );
        if (tombstone !== undefined) {
          const target =
            tombstone.mergedTypeId === null
              ? undefined
              : await findQualificationTypeById(tx, tombstone.mergedTypeId);
          if (target !== undefined && target.deletedAt === null) continue;
        }
        await ensureQualificationType(tx, tenantId, {
          name,
          isDefault: true,
          createdBy: SYSTEM_PRINCIPAL_ID,
        });
      }

      // 2c. D27 Lookup Data — the seven platform vocabularies. The
      //     fixed committed UUIDs make convergence identity-based, not
      //     label-based: an administrator may rename, deactivate, or
      //     archive a seeded row and seed refresh still treats it as
      //     present. Insert-if-absent only — never a reactivation,
      //     restore, rename, reorder, or provenance rewrite.
      for (const list of SEED_LOOKUP_DATA_LISTS) {
        const listRow = await ensureLookupDataList(tx, tenantId, {
          id: list.id,
          code: list.code,
          name: list.name,
          module: list.module,
          isBuiltin: true,
          createdBy: SYSTEM_PRINCIPAL_ID,
        });
        for (const value of list.values) {
          await ensureLookupDataValue(tx, tenantId, {
            id: value.id,
            listId: listRow.id,
            label: value.label,
            position: value.position,
            isSeeded: true,
            createdBy: SYSTEM_PRINCIPAL_ID,
          });
        }
      }

      // 2d. The leave module's seed surface (P3-T1): the §2.1 starter
      //     types + the §4.1 `leave.yearStart` default. The type ensure
      //     converges on the FOREVER-code unique (leave.md §2.1/§10 —
      //     an archived starter type still reserves its code, so a
      //     tenant that archived one keeps it archived; the ensure
      //     returns the row, never resurrects). `leave.yearStart` is
      //     ensure-if-absent — the tenant owns the value the instant
      //     the row exists (ensureTenantSetting is DO-NOTHING, not the
      //     upsert's DO-UPDATE).
      for (const t of SEED_LEAVE_TYPES) {
        await ensureLeaveType(tx, tenantId, {
          code: t.code,
          name: t.name,
          paid: t.paid,
          requiresAttachment: t.requiresAttachment ?? false,
          allowHalfDay: t.allowHalfDay ?? false,
          allowNegativeBalance: t.allowNegativeBalance ?? false,
          createdBy: SYSTEM_PRINCIPAL_ID,
        });
      }
      await ensureTenantSetting(
        tx,
        tenantId,
        SEED_LEAVE_YEAR_START_KEY,
        SEED_LEAVE_YEAR_START,
        SYSTEM_PRINCIPAL_ID,
      );

      // 2e. The notification copy's starter set (P3-T8 — `03` §8 +
      //     leave.md §12.2): one `inapp`/`en` template per derivation
      //     type the consumer renders. The ensure is all-states like
      //     the leave-type pass — a tenant-edited or deleted template
      //     is never rewritten (the tenant owns the row the instant it
      //     exists; the seeded `en` constants stay the consumer's
      //     fallback copy regardless).
      for (const t of SEED_NOTIFICATION_TEMPLATES) {
        await ensureNotificationTemplate(tx, tenantId, {
          key: t.key,
          channel: t.channel,
          locale: t.locale,
          subject: t.subject,
          body: t.body,
          createdBy: SYSTEM_PRINCIPAL_ID,
        });
      }

      // 2f. P5-T3 — the built-in leave approval definition + published
      //     v1 graph (workflow-reporting §7 step 2). Idempotent like the
      //     rest of seed refresh; existing tenants converge without a
      //     parallel code-native approval path.
      await ensureBuiltInWorkflowGraph(tx, tenantId);

      // 3. The initial admin — T4 invite model: `invited` user + bound
      //    invite token; the admin sets the real password through
      //    /auth/invite/accept.
      let admin = await findUserByNormalizedEmail(tx, spec.normalizedEmail);
      const adminCreated = admin === undefined;
      admin ??= await insertUser(tx, tenantId, {
        email: spec.email,
        normalizedEmail: spec.normalizedEmail,
        displayName: spec.displayName,
        status: "invited",
        createdBy: SYSTEM_PRINCIPAL_ID,
      });
      const adminRoleId = roleIds.get(SEED_ADMIN_ROLE_KEY);
      const sysadminRoleId = roleIds.get(SEED_SYSADMIN_ROLE_KEY);
      if (adminRoleId === undefined || sysadminRoleId === undefined) {
        throw new Error("seed: seeded roles missing after ensure");
      }
      // The initial admin binds BOTH seeded roles — without the
      // sysadmin binding nobody could reach §10's purged surface or
      // unpurge on a fresh tenant.
      const grantedKeys: string[] = [];
      for (const [key, roleId] of [
        [SEED_ADMIN_ROLE_KEY, adminRoleId],
        [SEED_SYSADMIN_ROLE_KEY, sysadminRoleId],
      ] as const) {
        if (
          await ensureUserRole(tx, tenantId, {
            userId: admin.id,
            roleId,
            scopeType: "all",
            createdBy: SYSTEM_PRINCIPAL_ID,
          })
        ) {
          grantedKeys.push(key);
        }
      }

      // The seed is a tenant-defining write — audited once, when the
      // admin row is actually created (a claimed-but-killed re-run that
      // finds the admin already seeded must not re-record the same
      // fact; the chain records what HAPPENED, not what was attempted).
      if (adminCreated) {
        await this.audit.append(tx, tenantId, {
          action: "tenant.seeded",
          actorType: "system_job",
          entityType: "tenant",
          entityId: tenantId,
          newValues: {
            adminUserId: admin.id,
            adminEmail: spec.normalizedEmail,
            roles: SEED_ROLES.length,
            permissions: SEED_PERMISSIONS.length,
          },
        });
      } else if (grantedKeys.length > 0 && admin.status !== "invited") {
        // A refresh that binds NEW roles to an existing ACTIVE admin is
        // a real privilege change — it must land its own audit row (the
        // tenant.seeded branch above only runs when the user was
        // created, so a convergent grant would otherwise be silent).
        await this.appendRoleGrant(tx, tenantId, admin.id, grantedKeys);
      }

      // 4. The invite — only while the admin is still `invited`.
      if (admin.status !== "invited") {
        return { adminUserId: admin.id };
      }
      const invite = await this.mintInvite(tx, tenantId, admin, spec.email);
      if (!adminCreated && grantedKeys.length > 0) {
        // Still-invited refresh: audit the grant AFTER the invite-token
        // writes. Invite acceptance orders its own tx token-write →
        // audit-lock; auditing the grant before minting would hold the
        // audit lock while waiting on a token row acceptance holds —
        // the cross-order deadlock PostgreSQL then aborts.
        await this.appendRoleGrant(tx, tenantId, admin.id, grantedKeys);
      }
      return {
        adminUserId: admin.id,
        inviteToken: invite.raw,
        inviteExpiresAt: invite.expiresAt,
      };
    });
  }

  /**
   * Re-issue the admin's invite outside the seed step — the finalize
   * path's recovery for a run that resumed past `seed` (its raw is
   * unrecoverable by design) or whose earlier token was lost/revoked.
   * Re-issue semantics: every pending invite dies; exactly one lives.
   */
  async issueAdminInvite(
    tenantId: string,
    adminUserId: string,
  ): Promise<{ raw: string; expiresAt: Date }> {
    return this.executor.withTenant(tenantId, async (tx) => {
      const user = await lockUserById(tx, adminUserId);
      if (user === undefined) {
        throw new Error("issueAdminInvite: admin user not found");
      }
      if (user.email === null) {
        throw new Error("issueAdminInvite: invited admin has no contact email");
      }
      return this.mintInvite(tx, tenantId, user, user.email);
    });
  }

  /**
   * Fixture/teardown seam — the system-created vocabulary `seedTenant`
   * writes that no domain repo owns (the §2.1 leave types + the
   * employee-core qualification catalog + the §12.2 notification
   * templates). Every row for the tenant dies; the pinned tenant
   * context scopes the delete. Sibling of the
   * EntitlementRepository `deleteAllFor` precedent.
   */
  async deleteSeededVocabulary(tenantId: string): Promise<void> {
    return this.executor.withTenant(tenantId, async (tx) => {
      await deleteLeaveTypes(tx);
      await deleteQualificationTypes(tx);
      await deleteNotificationTemplates(tx);
    });
  }

  /**
   * The seeded administrator — identified by the `tenant-admin` role
   * binding, not by the provision input's email (a resume with a drifted
   * input must still find THE admin the seed wrote).
   */
  async findAdminUser(tenantId: string): Promise<UserRow | undefined> {
    return this.executor.withTenant(tenantId, (tx) =>
      findUserByRoleKey(tx, SEED_ADMIN_ROLE_KEY),
    );
  }

  /**
   * The OPT-IN demo org set (P2-T5, spec 08 §9 — "the business schema
   * ships neutral tenant seed; demo seed is optional and clearly
   * marked"): `pnpm api seed demo --tenant <id>` writes SEED_DEMO_ORG
   * — the fictional "Arcadia" org — so surfaces have real rows on
   * demo/dev installs. NEVER part of `seedTenant`: production tenants
   * get the neutral seed only.
   *
   * Same idempotency contract as `seedTenant`: every write is
   * find-by-natural-key-then-insert, so re-runs converge without
   * duplicating. Rows are inserted in dependency order (entity roots
   * before children, dept roots before descendants, calendars before
   * holidays); the §4 invariants hold by construction — this is an
   * operator seam, not the write path services take.
   *
   * Returns the counts actually created this run.
   */
  async seedDemoOrg(
    tenantId: string,
  ): Promise<{ created: Record<string, number> }> {
    return this.executor.withTenant(tenantId, async (tx) => {
      const created: Record<string, number> = {};
      const bump = (key: string) => {
        created[key] = (created[key] ?? 0) + 1;
      };

      // Legal entities — roots first so parent codes resolve in one pass.
      const entityIds = new Map<string, string>();
      for (const pass of ["roots", "children"] as const) {
        for (const e of SEED_DEMO_ORG.legalEntities) {
          if ((e.parentCode === undefined) !== (pass === "roots")) continue;
          const existing = await findLegalEntityByCode(tx, e.code);
          const row =
            existing ??
            (await insertLegalEntity(tx, tenantId, {
              code: e.code,
              name: e.name,
              country: e.country,
              currencyCode: e.currencyCode,
              timezone: e.timezone,
              ...(e.parentCode === undefined
                ? {}
                : { parentEntityId: entityIds.get(e.parentCode) }),

              createdBy: SYSTEM_PRINCIPAL_ID,
            }));
          entityIds.set(e.code, row.id);
          if (existing === undefined) bump("legalEntities");
        }
      }

      // Departments — the same two-pass walk for the §4.2 forest.
      const departmentIds = new Map<string, string>();
      for (const pass of ["roots", "children"] as const) {
        for (const d of SEED_DEMO_ORG.departments) {
          if ((d.parentCode === undefined) !== (pass === "roots")) continue;
          const existing = await findDepartmentByCode(tx, d.code);
          const row =
            existing ??
            (await insertDepartment(tx, tenantId, {
              code: d.code,
              name: d.name,
              legalEntityId:
                d.entityCode === undefined
                  ? null
                  : (entityIds.get(d.entityCode) ?? null),
              parentDepartmentId:
                d.parentCode === undefined
                  ? null
                  : (departmentIds.get(d.parentCode) ?? null),

              createdBy: SYSTEM_PRINCIPAL_ID,
            }));
          departmentIds.set(d.code, row.id);
          if (existing === undefined) bump("departments");
        }
      }

      const gradeIds = new Map<string, string>();
      for (const g of SEED_DEMO_ORG.grades) {
        const existing = await findGradeByName(tx, g.name);
        const row =
          existing ??
          (await insertGrade(tx, tenantId, {
            name: g.name,
            rank: g.rank,
            createdBy: SYSTEM_PRINCIPAL_ID,
          }));
        gradeIds.set(g.name, row.id);
        if (existing === undefined) bump("grades");
      }

      for (const p of SEED_DEMO_ORG.positions) {
        // Positions carry no unique — idempotency keys on (code, title)
        // within the dept. The natural-key existence check sees every
        // lifecycle state: an archived fixture row still owns its key,
        // so a live-view lookup would silently duplicate it on re-run.
        const existing = await positionExists(tx, {
          code: p.code,
          title: p.title,
          ...(p.departmentCode === undefined
            ? {}
            : { departmentId: departmentIds.get(p.departmentCode) }),
        });
        if (!existing) {
          await insertPosition(tx, tenantId, {
            code: p.code,
            title: p.title,
            departmentId:
              p.departmentCode === undefined
                ? null
                : (departmentIds.get(p.departmentCode) ?? null),
            gradeId:
              p.gradeName === undefined
                ? null
                : (gradeIds.get(p.gradeName) ?? null),

            createdBy: SYSTEM_PRINCIPAL_ID,
          });
          bump("positions");
        }
      }

      for (const c of SEED_DEMO_ORG.costCenters) {
        const existing = await findCostCenterByCode(tx, c.code);
        if (existing === undefined) {
          await insertCostCenter(tx, tenantId, {
            code: c.code,
            name: c.name,
            legalEntityId:
              c.entityCode === undefined
                ? null
                : (entityIds.get(c.entityCode) ?? null),

            createdBy: SYSTEM_PRINCIPAL_ID,
          });
          bump("costCenters");
        }
      }

      for (const l of SEED_DEMO_ORG.locations) {
        const existing = await findLocationByCode(tx, l.code);
        if (existing === undefined) {
          await insertLocation(tx, tenantId, {
            code: l.code,
            name: l.name,
            country: l.country,
            timezone: l.timezone,
            ...(l.address === undefined ? {} : { address: l.address }),

            createdBy: SYSTEM_PRINCIPAL_ID,
          });
          bump("locations");
        }
      }

      for (const w of SEED_DEMO_ORG.workSchedules) {
        const existing = await findWorkScheduleByName(tx, w.name);
        if (existing === undefined) {
          await insertWorkSchedule(tx, tenantId, {
            name: w.name,
            timezone: w.timezone,
            weeklyPattern: w.weeklyPattern,
            hoursPerWeek: w.hoursPerWeek,

            createdBy: SYSTEM_PRINCIPAL_ID,
          });
          bump("workSchedules");
        }
      }

      for (const cal of SEED_DEMO_ORG.holidayCalendars) {
        const existingCal = await findHolidayCalendarByName(tx, cal.name);
        const calendar =
          existingCal ??
          (await insertHolidayCalendar(tx, tenantId, {
            name: cal.name,
            country: cal.country,
            ...(cal.region === undefined ? {} : { region: cal.region }),

            createdBy: SYSTEM_PRINCIPAL_ID,
          }));
        if (existingCal === undefined) bump("holidayCalendars");
        for (const h of SEED_DEMO_ORG.holidays) {
          // Same all-states natural-key rule as positions — an archived
          // demo holiday must not be re-created as an active duplicate.
          if (
            await holidayExists(tx, {
              calendarId: calendar.id,
              date: h.date,
              type: h.type,
            })
          )
            continue;
          await insertHoliday(tx, tenantId, {
            calendarId: calendar.id,
            date: h.date,
            name: h.name,
            type: h.type,

            createdBy: SYSTEM_PRINCIPAL_ID,
          });
          bump("holidays");
        }
      }

      // Demo people (P2-T6, spec 08 §9) — FICTIONAL employees +
      // employments + a couple of §3.2 lifecycle events. Operator
      // seam, same find-then-insert idempotency: the employeeNumber is
      // the natural key (a bound number resolves the employee on
      // re-run); `applied_at` is set — demo events are already-applied
      // history. SEED_DEMO_EMPLOYEES is manager-first so
      // `managerNumber` resolves in one pass. No outbox rows — the
      // outbox carries live-domain events for consumers; a seed run
      // records through its own audit row below.
      const employeeIds = new Map<string, string>();
      const employmentIds = new Map<string, string>();
      const collisions: string[] = [];
      for (const e of SEED_DEMO_EMPLOYEES) {
        const bound = await findEmploymentByEmployeeNumber(
          tx,
          e.employeeNumber,
        );
        if (bound !== undefined) {
          // The number binds — but only OUR fixture may be reused.
          // Seed-created employees are stamped by the system principal;
          // a bound number on a real (user-entered) employee is a
          // collision, and applying fixture history to it would be the
          // exact "seed mutates real data" defect 08 §9 forbids. Skip
          // the fixture AND its events — the maps stay empty, so the
          // event loop below can't reach that employment either.
          const owner = await findEmployeeById(tx, bound.employeeId);
          if (owner === undefined || owner.createdBy !== SYSTEM_PRINCIPAL_ID) {
            collisions.push(e.employeeNumber);
            continue;
          }
          employeeIds.set(e.employeeNumber, bound.employeeId);
          employmentIds.set(e.employeeNumber, bound.id);
          continue;
        }
        const managerEmployeeId =
          e.managerNumber === undefined
            ? null
            : (employeeIds.get(e.managerNumber) ?? null);
        const departmentId =
          e.departmentCode === undefined
            ? null
            : ((await findDepartmentByCode(tx, e.departmentCode))?.id ?? null);
        const positionId =
          e.positionCode === undefined
            ? null
            : ((await findPositionByCode(tx, e.positionCode))?.id ?? null);
        const locationId =
          e.locationCode === undefined
            ? null
            : ((await findLocationByCode(tx, e.locationCode))?.id ?? null);
        const employee = await insertEmployee(tx, tenantId, {
          firstName: e.firstName,
          lastName: e.lastName,
          preferredName: e.preferredName ?? null,
          workEmail: e.workEmail,
          phone: e.phone ?? null,
          status: "active",
          employeeNumber: e.employeeNumber,
          legalEntityId: entityIds.get(e.legalEntityCode) ?? null,
          departmentId,
          positionId,
          locationId,
          managerId: managerEmployeeId,
          createdBy: SYSTEM_PRINCIPAL_ID,
        });
        const employment = await insertEmployment(tx, tenantId, {
          employeeId: employee.id,
          legalEntityId: entityIds.get(e.legalEntityCode) ?? "",
          employeeNumber: e.employeeNumber,
          employmentType: e.employmentType ?? null,
          startDate: e.startDate,
          status: "active",
          jobTitle: e.jobTitle,
          departmentId,
          positionId,
          locationId,
          managerId: managerEmployeeId,
          createdBy: SYSTEM_PRINCIPAL_ID,
        });
        await insertLifecycleEvent(tx, tenantId, {
          employeeId: employee.id,
          type: "hire",
          effectiveDate: e.startDate,
          payload: { employmentId: employment.id, employment },
          actorId: SYSTEM_PRINCIPAL_ID,
          appliedAt: new Date(),
          createdBy: SYSTEM_PRINCIPAL_ID,
        });
        employeeIds.set(e.employeeNumber, employee.id);
        employmentIds.set(e.employeeNumber, employment.id);
        bump("employees");
        bump("employments");
        bump("lifecycleEvents");
      }

      // The seeded §3.2 events — applied history (mutations land with
      // the row, `applied_at` set). Idempotent on the event's natural
      // key so a re-run adds nothing.
      for (const ev of SEED_DEMO_LIFECYCLE_EVENTS) {
        const employeeId = employeeIds.get(ev.employeeNumber);
        const employmentId = employmentIds.get(ev.employeeNumber);
        if (employeeId === undefined || employmentId === undefined) continue;
        if (
          await lifecycleEventExists(tx, {
            employeeId,
            type: ev.type,
            effectiveDate: ev.effectiveDate,
          })
        )
          continue;
        const employment = await findEmploymentById(tx, employmentId);
        const changes: Record<string, { from: unknown; to: unknown }> = {};
        const patch: Record<string, unknown> = {};
        const employeePatch: Record<string, unknown> = {};
        if (ev.type === "probation" && ev.probationEndDate !== undefined) {
          patch["probationEndDate"] = ev.probationEndDate;
          changes["probationEndDate"] = {
            from: employment?.probationEndDate ?? null,
            to: ev.probationEndDate,
          };
        }
        if (ev.type === "confirmation" && ev.confirmationDate !== undefined) {
          patch["confirmationDate"] = ev.confirmationDate;
          changes["confirmationDate"] = {
            from: employment?.confirmationDate ?? null,
            to: ev.confirmationDate,
          };
        }
        if (ev.type === "promotion" && ev.positionCode !== undefined) {
          const position = await findPositionByCode(tx, ev.positionCode);
          if (position !== undefined) {
            patch["positionId"] = position.id;
            employeePatch["positionId"] = position.id;
            changes["positionId"] = {
              from: employment?.positionId ?? null,
              to: position.id,
            };
          }
        }
        if (
          ev.type === "transfer" &&
          (ev.departmentCode !== undefined || ev.locationCode !== undefined)
        ) {
          if (ev.departmentCode !== undefined) {
            const dept = await findDepartmentByCode(tx, ev.departmentCode);
            if (dept !== undefined) {
              patch["departmentId"] = dept.id;
              employeePatch["departmentId"] = dept.id;
              changes["departmentId"] = {
                from: employment?.departmentId ?? null,
                to: dept.id,
              };
            }
          }
          if (ev.locationCode !== undefined) {
            const loc = await findLocationByCode(tx, ev.locationCode);
            if (loc !== undefined) {
              patch["locationId"] = loc.id;
              employeePatch["locationId"] = loc.id;
              changes["locationId"] = {
                from: employment?.locationId ?? null,
                to: loc.id,
              };
            }
          }
        }
        if (Object.keys(patch).length > 0) {
          await updateEmployment(tx, employmentId, {
            ...patch,
            updatedBy: SYSTEM_PRINCIPAL_ID,
          });
        }
        if (Object.keys(employeePatch).length > 0) {
          await updateEmployee(tx, employeeId, {
            ...employeePatch,
            updatedBy: SYSTEM_PRINCIPAL_ID,
          });
        }
        await insertLifecycleEvent(tx, tenantId, {
          employeeId,
          type: ev.type,
          effectiveDate: ev.effectiveDate,
          payload: { employmentId, changes },
          reason: ev.reason ?? null,
          actorId: SYSTEM_PRINCIPAL_ID,
          appliedAt: new Date(),
          createdBy: SYSTEM_PRINCIPAL_ID,
        });
        bump("lifecycleEvents");
      }

      // Audited once, only when the demo set actually created rows —
      // the chain records what HAPPENED, not converged no-ops.
      const total = Object.values(created).reduce((a, b) => a + b, 0);
      if (total > 0) {
        await this.audit.append(tx, tenantId, {
          action: "org.demo.seeded",
          actorType: "system_job",
          entityType: "tenant",
          entityId: tenantId,
          newValues: {
            created,
            ...(collisions.length === 0 ? {} : { collisions }),
          },
        });
      }
      return { created };
    });
  }

  /**
   * The role-grant audit row for a convergent refresh — a privilege
   * change that must never be silent. Callers order it: after the
   * invite-token writes for a still-invited admin (the acceptance
   * path's token-write → audit-lock order), directly for an active one.
   */
  private appendRoleGrant(
    tx: BusinessTx,
    tenantId: string,
    adminId: string,
    roleKeys: string[],
  ): Promise<unknown> {
    return this.audit.append(tx, tenantId, {
      action: "tenant.seed.role-granted",
      actorType: "system_job",
      entityType: "user",
      entityId: adminId,
      newValues: { roleKeys },
    });
  }

  /**
   * Mint-and-store one invite: revokes any pending invite for the user
   * first so exactly one is ever live (the same re-issue rule the T4
   * invite flow applies). Caller holds the raw; the row holds sha256.
   */
  private async mintInvite(
    tx: BusinessTx,
    tenantId: string,
    user: UserRow,
    email: string,
  ): Promise<{ raw: string; expiresAt: Date }> {
    const now = new Date();
    await revokePendingUserTokens(tx, user.id, now, SYSTEM_PRINCIPAL_ID);
    // `<tenantId>.<secret>` — acceptance is platform-scoped (adr/0008)
    // and must locate this tenant's RLS'd token row.
    const raw = this.tokens.mintInviteToken(tenantId);
    const expiresAt = new Date(now.getTime() + INVITE_TTL_HOURS * 3_600_000);
    const row = await insertUserToken(tx, tenantId, {
      userId: user.id,
      email: email.trim().toLowerCase(),
      type: "invite",
      tokenHash: this.tokens.hashToken(raw),
      expiresAt,
      invitedBy: SYSTEM_PRINCIPAL_ID,
      createdBy: SYSTEM_PRINCIPAL_ID,
    });
    // Invite issuance is a credential-bearing write — audited in the
    // same commit (revoke+mint+audit; the raw value is NEVER recorded —
    // the row carries only the sha256 the token table already holds,
    // and `*tokenHash` is denylisted anyway).
    await this.audit.append(tx, tenantId, {
      action: "user.invite.issue",
      actorType: "system_job",
      entityType: "userToken",
      entityId: row.id,
      changedFields: ["status"],
      newValues: {
        userId: user.id,
        email,
        type: "invite",
        status: "pending",
        expiresAt,
      },
    });
    return { raw, expiresAt };
  }
}
