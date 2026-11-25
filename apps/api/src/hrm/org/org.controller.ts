import type { DataEnvelope } from "@myofficehrm/contracts";
import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import type { Request } from "express";

import {
  CurrentUser,
  RequiresPermissions,
} from "../../shared/auth/decorators.js";
import type { AuthPrincipal } from "../../shared/auth/principal.js";
import {
  resolveRequestId,
  type RequestWithId,
} from "../../shared/request-id/request-id.interceptor.js";
import {
  bulkRestoreBody,
  collectionParam,
  costCenterCreateBody,
  costCenterPatchBody,
  departmentCreateBody,
  departmentPatchBody,
  gradeCreateBody,
  gradePatchBody,
  holidayCalendarCreateBody,
  holidayCalendarPatchBody,
  holidayCreateBody,
  holidayPatchBody,
  legalEntityCreateBody,
  legalEntityPatchBody,
  listQuery,
  locationCreateBody,
  locationPatchBody,
  parseBody,
  positionCreateBody,
  positionPatchBody,
  purgeBody,
  uuidParam,
  workScheduleCreateBody,
  workSchedulePatchBody,
} from "./org.dto.js";
import { OrgService, type OrgRequestMeta } from "./org.service.js";

/**
 * The org surface (P2-T5 — spec `03` §4 + employee-core §10:
 * `org/* = entities/departments/positions/grades/cost-centers/
 * locations/work-schedules/holiday-calendars`).
 *
 * Route posture — every route is tenant-resolved + authenticated;
 * reads carry `org:read`, mutations `org:write` (the seeded keys; the
 * global guards deny unauthenticated/permissionless requests before a
 * handler runs — 401 `UNAUTHENTICATED` / 403 `PERMISSION_DENIED`).
 * Cross-tenant ids are RLS-invisible: reads return 404 `NOT_FOUND`.
 *
 * List endpoints are the picker surface the employee card consumes —
 * id + code + display name, `active=true`-filterable; departments add
 * `GET /org/departments/tree` for the forest + materialized `path`.
 * `?view=list|archived|purged` selects §10's lifecycle view on every
 * list read — `purged` is system-administrator-role-gated.
 *
 * Lifecycle (§10's four-state model) rides generic `:collection`
 * routes — one engine, nine collections: `POST :collection/:id/archive`
 * (org:archive), `DELETE :collection/:id` (hard delete — privilege +
 * zero-refs gated at the service), `POST :collection/:id/restore` +
 * `POST :collection/restore` bulk (org:restore), `POST :collection/:id/
 * purge` (org:purge + reason) and `POST :collection/:id/unpurge`
 * (system-administrator role). PATCH `active` flips are the
 * activate/deactivate transition — archived/purged rows reject them.
 */
@Controller("org")
export class OrgController {
  constructor(@Inject(OrgService) private readonly org: OrgService) {}

  // ── Legal entities ────────────────────────────────────────────────

  @RequiresPermissions("org:read")
  @Get("legal-entities")
  async listLegalEntities(
    @CurrentUser() principal: AuthPrincipal,
    @Query() query: unknown,
    @Req() request: RequestWithId,
  ) {
    const q = parseBody(listQuery, query ?? {});
    return this.envelope(
      request,
      await this.org.listLegalEntities(q, principal),
    );
  }

  @RequiresPermissions("org:read")
  @Get("legal-entities/:id")
  async getLegalEntity(@Param("id") id: string, @Req() request: RequestWithId) {
    return this.envelope(
      request,
      await this.org.getLegalEntity(parseBody(uuidParam, id)),
    );
  }

  @RequiresPermissions("org:write")
  @Post("legal-entities")
  async createLegalEntity(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(legalEntityCreateBody, body);
    return this.envelope(
      request,
      await this.org.createLegalEntity(input, principal, meta(request)),
    );
  }

  @RequiresPermissions("org:write")
  @Patch("legal-entities/:id")
  async updateLegalEntity(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(legalEntityPatchBody, body);
    return this.envelope(
      request,
      await this.org.updateLegalEntity(
        parseBody(uuidParam, id),
        input,
        principal,
        meta(request),
      ),
    );
  }

  // ── Departments ───────────────────────────────────────────────────

  @RequiresPermissions("org:read")
  @Get("departments")
  async listDepartments(
    @CurrentUser() principal: AuthPrincipal,
    @Query() query: unknown,
    @Req() request: RequestWithId,
  ) {
    const q = parseBody(listQuery, query ?? {});
    return this.envelope(request, await this.org.listDepartments(q, principal));
  }

  /** The §4.2 forest — the picker/e2e tree read. Registered before
   *  `departments/:id` so "tree" never binds as an id. */
  @RequiresPermissions("org:read")
  @Get("departments/tree")
  async departmentTree(@Query() query: unknown, @Req() request: RequestWithId) {
    const q = parseBody(listQuery, query ?? {});
    return this.envelope(request, {
      items: await this.org.departmentTree(q),
      nextCursor: null,
    });
  }

  @RequiresPermissions("org:read")
  @Get("departments/:id")
  async getDepartment(@Param("id") id: string, @Req() request: RequestWithId) {
    return this.envelope(
      request,
      await this.org.getDepartment(parseBody(uuidParam, id)),
    );
  }

  @RequiresPermissions("org:write")
  @Post("departments")
  async createDepartment(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(departmentCreateBody, body);
    return this.envelope(
      request,
      await this.org.createDepartment(input, principal, meta(request)),
    );
  }

  @RequiresPermissions("org:write")
  @Patch("departments/:id")
  async updateDepartment(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(departmentPatchBody, body);
    return this.envelope(
      request,
      await this.org.updateDepartment(
        parseBody(uuidParam, id),
        input,
        principal,
        meta(request),
      ),
    );
  }

  // ── Grades ────────────────────────────────────────────────────────

  @RequiresPermissions("org:read")
  @Get("grades")
  async listGrades(
    @CurrentUser() principal: AuthPrincipal,
    @Query() query: unknown,
    @Req() request: RequestWithId,
  ) {
    const q = parseBody(listQuery, query ?? {});
    return this.envelope(request, await this.org.listGrades(q, principal));
  }

  @RequiresPermissions("org:read")
  @Get("grades/:id")
  async getGrade(@Param("id") id: string, @Req() request: RequestWithId) {
    return this.envelope(
      request,
      await this.org.getGrade(parseBody(uuidParam, id)),
    );
  }

  @RequiresPermissions("org:write")
  @Post("grades")
  async createGrade(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(gradeCreateBody, body);
    return this.envelope(
      request,
      await this.org.createGrade(input, principal, meta(request)),
    );
  }

  @RequiresPermissions("org:write")
  @Patch("grades/:id")
  async updateGrade(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(gradePatchBody, body);
    return this.envelope(
      request,
      await this.org.updateGrade(
        parseBody(uuidParam, id),
        input,
        principal,
        meta(request),
      ),
    );
  }

  // ── Positions ─────────────────────────────────────────────────────

  @RequiresPermissions("org:read")
  @Get("positions")
  async listPositions(
    @CurrentUser() principal: AuthPrincipal,
    @Query() query: unknown,
    @Req() request: RequestWithId,
  ) {
    const q = parseBody(listQuery, query ?? {});
    return this.envelope(request, await this.org.listPositions(q, principal));
  }

  @RequiresPermissions("org:read")
  @Get("positions/:id")
  async getPosition(@Param("id") id: string, @Req() request: RequestWithId) {
    return this.envelope(
      request,
      await this.org.getPosition(parseBody(uuidParam, id)),
    );
  }

  @RequiresPermissions("org:write")
  @Post("positions")
  async createPosition(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(positionCreateBody, body);
    return this.envelope(
      request,
      await this.org.createPosition(input, principal, meta(request)),
    );
  }

  @RequiresPermissions("org:write")
  @Patch("positions/:id")
  async updatePosition(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(positionPatchBody, body);
    return this.envelope(
      request,
      await this.org.updatePosition(
        parseBody(uuidParam, id),
        input,
        principal,
        meta(request),
      ),
    );
  }

  // ── Cost centers ──────────────────────────────────────────────────

  @RequiresPermissions("org:read")
  @Get("cost-centers")
  async listCostCenters(
    @CurrentUser() principal: AuthPrincipal,
    @Query() query: unknown,
    @Req() request: RequestWithId,
  ) {
    const q = parseBody(listQuery, query ?? {});
    return this.envelope(request, await this.org.listCostCenters(q, principal));
  }

  @RequiresPermissions("org:read")
  @Get("cost-centers/:id")
  async getCostCenter(@Param("id") id: string, @Req() request: RequestWithId) {
    return this.envelope(
      request,
      await this.org.getCostCenter(parseBody(uuidParam, id)),
    );
  }

  @RequiresPermissions("org:write")
  @Post("cost-centers")
  async createCostCenter(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(costCenterCreateBody, body);
    return this.envelope(
      request,
      await this.org.createCostCenter(input, principal, meta(request)),
    );
  }

  @RequiresPermissions("org:write")
  @Patch("cost-centers/:id")
  async updateCostCenter(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(costCenterPatchBody, body);
    return this.envelope(
      request,
      await this.org.updateCostCenter(
        parseBody(uuidParam, id),
        input,
        principal,
        meta(request),
      ),
    );
  }

  // ── Locations ─────────────────────────────────────────────────────

  @RequiresPermissions("org:read")
  @Get("locations")
  async listLocations(
    @CurrentUser() principal: AuthPrincipal,
    @Query() query: unknown,
    @Req() request: RequestWithId,
  ) {
    const q = parseBody(listQuery, query ?? {});
    return this.envelope(request, await this.org.listLocations(q, principal));
  }

  @RequiresPermissions("org:read")
  @Get("locations/:id")
  async getLocation(@Param("id") id: string, @Req() request: RequestWithId) {
    return this.envelope(
      request,
      await this.org.getLocation(parseBody(uuidParam, id)),
    );
  }

  @RequiresPermissions("org:write")
  @Post("locations")
  async createLocation(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(locationCreateBody, body);
    return this.envelope(
      request,
      await this.org.createLocation(input, principal, meta(request)),
    );
  }

  @RequiresPermissions("org:write")
  @Patch("locations/:id")
  async updateLocation(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(locationPatchBody, body);
    return this.envelope(
      request,
      await this.org.updateLocation(
        parseBody(uuidParam, id),
        input,
        principal,
        meta(request),
      ),
    );
  }

  // ── Work schedules ────────────────────────────────────────────────

  @RequiresPermissions("org:read")
  @Get("work-schedules")
  async listWorkSchedules(
    @CurrentUser() principal: AuthPrincipal,
    @Query() query: unknown,
    @Req() request: RequestWithId,
  ) {
    const q = parseBody(listQuery, query ?? {});
    return this.envelope(
      request,
      await this.org.listWorkSchedules(q, principal),
    );
  }

  @RequiresPermissions("org:read")
  @Get("work-schedules/:id")
  async getWorkSchedule(
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.org.getWorkSchedule(parseBody(uuidParam, id)),
    );
  }

  @RequiresPermissions("org:write")
  @Post("work-schedules")
  async createWorkSchedule(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(workScheduleCreateBody, body);
    return this.envelope(
      request,
      await this.org.createWorkSchedule(input, principal, meta(request)),
    );
  }

  @RequiresPermissions("org:write")
  @Patch("work-schedules/:id")
  async updateWorkSchedule(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(workSchedulePatchBody, body);
    return this.envelope(
      request,
      await this.org.updateWorkSchedule(
        parseBody(uuidParam, id),
        input,
        principal,
        meta(request),
      ),
    );
  }

  // ── Holiday calendars + holidays ──────────────────────────────────

  @RequiresPermissions("org:read")
  @Get("holiday-calendars")
  async listHolidayCalendars(
    @CurrentUser() principal: AuthPrincipal,
    @Query() query: unknown,
    @Req() request: RequestWithId,
  ) {
    const q = parseBody(listQuery, query ?? {});
    return this.envelope(
      request,
      await this.org.listHolidayCalendars(q, principal),
    );
  }

  @RequiresPermissions("org:read")
  @Get("holiday-calendars/:id")
  async getHolidayCalendar(
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.org.getHolidayCalendar(parseBody(uuidParam, id)),
    );
  }

  @RequiresPermissions("org:write")
  @Post("holiday-calendars")
  async createHolidayCalendar(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(holidayCalendarCreateBody, body);
    return this.envelope(
      request,
      await this.org.createHolidayCalendar(input, principal, meta(request)),
    );
  }

  @RequiresPermissions("org:write")
  @Patch("holiday-calendars/:id")
  async updateHolidayCalendar(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(holidayCalendarPatchBody, body);
    return this.envelope(
      request,
      await this.org.updateHolidayCalendar(
        parseBody(uuidParam, id),
        input,
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("org:read")
  @Get("holidays")
  async listHolidays(
    @CurrentUser() principal: AuthPrincipal,
    @Query() query: unknown,
    @Req() request: RequestWithId,
  ) {
    const q = parseBody(listQuery, query ?? {});
    return this.envelope(request, await this.org.listHolidays(q, principal));
  }

  @RequiresPermissions("org:read")
  @Get("holidays/:id")
  async getHoliday(@Param("id") id: string, @Req() request: RequestWithId) {
    return this.envelope(
      request,
      await this.org.getHoliday(parseBody(uuidParam, id)),
    );
  }

  @RequiresPermissions("org:write")
  @Post("holidays")
  async createHoliday(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(holidayCreateBody, body);
    return this.envelope(
      request,
      await this.org.createHoliday(input, principal, meta(request)),
    );
  }

  @RequiresPermissions("org:write")
  @Patch("holidays/:id")
  async updateHoliday(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(holidayPatchBody, body);
    return this.envelope(
      request,
      await this.org.updateHoliday(
        parseBody(uuidParam, id),
        input,
        principal,
        meta(request),
      ),
    );
  }

  // ── Lifecycle transitions (§10 — generic across the nine collections) ─
  //
  // `POST :collection/:id/archive` — Archived (`deleted_at` + inactive).
  // `DELETE :collection/:id` — hard delete: the service gates on the
  //   creator / `org:hard-delete` / system-administrator privilege AND
  //   zero references (no route permission — the OR-gate is the rule).
  // `POST :collection/:id/restore` — single restore → Active.
  // `POST :collection/restore` — bulk: `{ids, active}` applies the
  //   UI-prompted target status.
  // `POST :collection/:id/purge` — `{reason}` rides the audit payload.
  // `POST :collection/:id/unpurge` — Purged → Archived, sysadmin only.

  @RequiresPermissions("org:archive")
  @Post(":collection/:id/archive")
  async archive(
    @CurrentUser() principal: AuthPrincipal,
    @Param("collection") collection: string,
    @Param("id") id: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.org.archive(
        parseBody(collectionParam, collection),
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  // No @RequiresPermissions — §10's gate is an OR: the record's creator
  // OR `org:hard-delete` OR the system-administrator role; the service
  // evaluates it (after existence — a cross-tenant id stays a 404).
  @Delete(":collection/:id")
  async hardDelete(
    @CurrentUser() principal: AuthPrincipal,
    @Param("collection") collection: string,
    @Param("id") id: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.org.hardDelete(
        parseBody(collectionParam, collection),
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("org:restore")
  @Post(":collection/restore")
  async restoreBulk(
    @CurrentUser() principal: AuthPrincipal,
    @Param("collection") collection: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(bulkRestoreBody, body);
    return this.envelope(
      request,
      await this.org.restoreBulk(
        parseBody(collectionParam, collection),
        input.ids,
        input.active,
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("org:restore")
  @Post(":collection/:id/restore")
  async restore(
    @CurrentUser() principal: AuthPrincipal,
    @Param("collection") collection: string,
    @Param("id") id: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.org.restore(
        parseBody(collectionParam, collection),
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("org:purge")
  @Post(":collection/:id/purge")
  async purge(
    @CurrentUser() principal: AuthPrincipal,
    @Param("collection") collection: string,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(purgeBody, body);
    return this.envelope(
      request,
      await this.org.purge(
        parseBody(collectionParam, collection),
        parseBody(uuidParam, id),
        input.reason,
        principal,
        meta(request),
      ),
    );
  }

  // No @RequiresPermissions — §10 binds the system-administrator ROLE,
  // which the permission set cannot express; the service enforces it.
  @Post(":collection/:id/unpurge")
  async unpurge(
    @CurrentUser() principal: AuthPrincipal,
    @Param("collection") collection: string,
    @Param("id") id: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.org.unpurge(
        parseBody(collectionParam, collection),
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  // ── Envelope plumbing ─────────────────────────────────────────────

  private envelope<T>(request: RequestWithId, result: T): DataEnvelope<T> {
    return { data: result, requestId: requestIdOf(request) };
  }
}

function meta(request: Request): OrgRequestMeta {
  const ua = request.headers["user-agent"];
  const ip = request.ip;
  const requestId = requestIdOf(request);
  return {
    ...(ip === undefined || ip === "" ? {} : { ip }),
    ...(ua === undefined ? {} : { userAgent: ua }),
    requestId,
  };
}

function requestIdOf(request: RequestWithId): string {
  return request.requestId ?? resolveRequestId(request);
}
