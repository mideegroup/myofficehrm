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
  Put,
  Query,
  Req,
} from "@nestjs/common";
import type { Request } from "express";

import {
  CurrentUser,
  RequiresPermissions,
} from "../../shared/auth/decorators.js";
import type { AuthPrincipal } from "../../shared/auth/principal.js";
import { SkipsRowversionCheck } from "../../shared/concurrency/skips-rowversion-check.decorator.js";
import {
  resolveRequestId,
  type RequestWithId,
} from "../../shared/request-id/request-id.interceptor.js";
import {
  addressDeleteBody,
  addressPutBody,
  addressTypeParam,
  bulkRestoreBody,
  employeePatchBody,
  hireBody,
  historicalEmploymentBody,
  lifecycleEventBody,
  listQuery,
  parseBody,
  purgeBody,
  uuidParam,
} from "./employee.dto.js";
import { EMPLOYEE_RECORD_TYPE } from "./employee.record-type.js";
import {
  EmployeeService,
  type EmployeeRequestMeta,
} from "./employee.service.js";

/**
 * The employee surface (P2-T6 — employee-core §10 + spec `03` §5/§10):
 *
 *   `POST   /employees`                        — the §3.2 hire event:
 *     Employee + Employment + lifecycle row + outbox + audit, ONE tx.
 *   `GET    /employees`                        — `?view=list|archived|
 *     purged` (purged is sysadmin-role-gated) + `status`/`managerId`/
 *     `departmentId` filters + cursor pagination. Row-scoped
 *     (P2-T8): `employee:read` sees all (or its `scope_*` bound),
 *     `team:read` sees the subtree, a linked user sees their own
 *     record — object-level gates a flat key can't express.
 *   `GET    /employees/:id`                    — field-filtered read
 *     (§8.2: no `identity:read` → identity-group columns omitted;
 *     §8.3: a self read returns the self column), plus `rowversion`,
 *     `updatedBy` and the home/mailing addresses (`identity:read`).
 *   `PATCH  /employees/:id`                    — person fields + the
 *     user link + employee-level assignment fields + the home/mailing
 *     addresses, saved together. `expectedRowversion` is required
 *     (`02` §10.1); so it is on the address PUT and DELETE below, which
 *     move the employee's version too. `status` and the
 *     employment mirrors are NEVER writable here — they move only
 *     through lifecycle events.
 *   `GET    /employees/:id/employments`        — the employment
 *     periods (§2.1 — history never rewrites).
 *   `GET    /employments/:id`                  — one period.
 *   `GET    /employees/:id/lifecycle-events`   — the append-only log
 *     (§3.1) — the business truth the mirrors denormalize.
 *   `POST   /employees/:id/lifecycle-events`   — the §3.2 write path:
 *     state + event row + outbox + audit in one tx; backdated events
 *     never clobber newer-dated fields; future-dated record pending.
 *   `GET    /employees/:id/addresses`          — the `identity` field
 *     group's sub-resource — `identity:read` gated at the service.
 *   `PUT    /employees/:id/addresses/:type`    — one address per type
 *     (upsert), `identity:write` gated.
 *   `DELETE /employees/:id/addresses/:type`    — `identity:write`.
 *
 * Visibility transitions (§10's domain profile — audit events, never
 * lifecycle_events rows, never `status` writes):
 *   `POST   /employees/:id/archive`   — employee:archive.
 *   `POST   /employees/:id/restore` + `POST /employees/restore` bulk
 *     (`{ids}` only — no status prompt on the domain profile) —
 *     employee:restore.
 *   `POST   /employees/:id/purge`     — employee:purge + reason.
 *   `POST   /employees/:id/unpurge`   — system-administrator role.
 *   `DELETE /employees/:id`           — hard delete: the service gates
 *     creator | `employee:hard-delete` | sysadmin AND zero references
 *     (no route permission — the OR-gate is the rule).
 */
@Controller()
export class EmployeeController {
  constructor(
    @Inject(EmployeeService) private readonly service: EmployeeService,
  ) {}

  // ── Employees ─────────────────────────────────────────────────────

  // No @RequiresPermissions — P2-T8: `employee:read`/`team:read`/self
  // is an OR + row-set the guard can't evaluate; the service resolves
  // the scope and filters (§8.2's intersection).
  @Get("employees")
  async list(
    @CurrentUser() principal: AuthPrincipal,
    @Query() query: unknown,
    @Req() request: RequestWithId,
  ) {
    const q = parseBody(listQuery, query ?? {});
    return this.envelope(
      request,
      await this.service.list(q, principal, meta(request)),
    );
  }

  // No @RequiresPermissions — the row-scope gate is object-level
  // (scope set | own record); the service maps out-of-scope to 404.
  @Get("employees/:id")
  async get(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.get(
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("employee:create")
  @Post("employees")
  async hire(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(hireBody, body);
    return this.envelope(
      request,
      await this.service.hire(input, principal, meta(request)),
    );
  }

  @RequiresPermissions("employee:write")
  @Patch("employees/:id")
  async update(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(employeePatchBody, body);
    return this.envelope(
      request,
      await this.service.update(
        parseBody(uuidParam, id),
        input,
        principal,
        meta(request),
      ),
    );
  }

  // ── Employments ───────────────────────────────────────────────────

  // No @RequiresPermissions — employments inherit the parent's
  // row-scope gate (service-level).
  @Get("employees/:id/employments")
  async listEmployments(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.listEmployments(parseBody(uuidParam, id), principal),
    );
  }

  // No @RequiresPermissions — the employment's employee row gates.
  @Get("employments/:id")
  async getEmployment(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.getEmployment(parseBody(uuidParam, id), principal),
    );
  }

  /** Employment History — records an ENDED period on an existing
   *  employee (migration/backfill). Employee status never changes;
   *  the period lands with its own hire/separation event pair. */
  @RequiresPermissions("employee:write")
  @Post("employees/:id/employments")
  async addEmployment(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(historicalEmploymentBody, body);
    return this.envelope(
      request,
      await this.service.addEmployment(
        parseBody(uuidParam, id),
        input,
        principal,
        meta(request),
      ),
    );
  }

  // ── Lifecycle events (§3.2's write path + the §3.1 append-only log) ─

  // No @RequiresPermissions — the parent's row-scope gate applies.
  @Get("employees/:id/lifecycle-events")
  async listLifecycleEvents(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.listLifecycleEvents(
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  @SkipsRowversionCheck({
    recordType: EMPLOYEE_RECORD_TYPE,
    reason: "a dated lifecycle event applies on top of the current state",
  })
  @RequiresPermissions("employee:write")
  @Post("employees/:id/lifecycle-events")
  async recordEvent(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(lifecycleEventBody, body);
    return this.envelope(
      request,
      await this.service.recordEvent(
        parseBody(uuidParam, id),
        input,
        principal,
        meta(request),
      ),
    );
  }

  // ── Addresses (the `identity` group's sub-resource — the group keys
  //     gate the WHOLE resource at the service, not just columns) ─────

  // No @RequiresPermissions — row scope + the `identity` group check
  // are service-level (the §8.3 self column reads own addresses).
  @Get("employees/:id/addresses")
  async listAddresses(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.listAddresses(
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("employee:write")
  @Put("employees/:id/addresses/:type")
  async upsertAddress(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Param("type") type: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(addressPutBody, body);
    return this.envelope(
      request,
      await this.service.upsertAddress(
        parseBody(uuidParam, id),
        parseBody(addressTypeParam, type),
        input,
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("employee:write")
  @Delete("employees/:id/addresses/:type")
  async deleteAddress(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Param("type") type: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(addressDeleteBody, body ?? {});
    return this.envelope(
      request,
      await this.service.deleteAddress(
        parseBody(uuidParam, id),
        parseBody(addressTypeParam, type),
        input,
        principal,
        meta(request),
      ),
    );
  }

  // ── §10 visibility transitions (audit events, NOT domain events) ──

  @SkipsRowversionCheck({
    recordType: EMPLOYEE_RECORD_TYPE,
    reason: "an administrative transition, not an edit of the record",
  })
  @RequiresPermissions("employee:archive")
  @Post("employees/:id/archive")
  async archive(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.archive(
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  @SkipsRowversionCheck({
    recordType: EMPLOYEE_RECORD_TYPE,
    reason: "an administrative transition, not an edit of the record",
  })
  @RequiresPermissions("employee:restore")
  @Post("employees/restore")
  async restoreBulk(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(bulkRestoreBody, body);
    return this.envelope(
      request,
      await this.service.restoreBulk(input.ids, principal, meta(request)),
    );
  }

  @SkipsRowversionCheck({
    recordType: EMPLOYEE_RECORD_TYPE,
    reason: "an administrative transition, not an edit of the record",
  })
  @RequiresPermissions("employee:restore")
  @Post("employees/:id/restore")
  async restore(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.restore(
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  @SkipsRowversionCheck({
    recordType: EMPLOYEE_RECORD_TYPE,
    reason: "an administrative transition, not an edit of the record",
  })
  @RequiresPermissions("employee:purge")
  @Post("employees/:id/purge")
  async purge(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(purgeBody, body);
    return this.envelope(
      request,
      await this.service.purge(
        parseBody(uuidParam, id),
        input.reason,
        principal,
        meta(request),
      ),
    );
  }

  // No @RequiresPermissions — §10 binds the system-administrator ROLE,
  // which the permission set cannot express; the service enforces it.
  @SkipsRowversionCheck({
    recordType: EMPLOYEE_RECORD_TYPE,
    reason: "an administrative transition, not an edit of the record",
  })
  @Post("employees/:id/unpurge")
  async unpurge(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.unpurge(
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  // No @RequiresPermissions — §10's OR-gate (creator | employee:hard-
  // delete | sysadmin role) lives at the service; a cross-tenant id
  // stays a 404 before the gate evaluates.
  @SkipsRowversionCheck({
    recordType: EMPLOYEE_RECORD_TYPE,
    reason: "an administrative transition, not an edit of the record",
  })
  @Delete("employees/:id")
  async hardDelete(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.hardDelete(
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

function requestIdOf(request: RequestWithId): string {
  return resolveRequestId(request);
}

function meta(request: Request): EmployeeRequestMeta {
  const ua = request.headers["user-agent"];
  const ip = request.ip;
  const requestId = requestIdOf(request);
  return {
    ...(ip === undefined || ip === "" ? {} : { ip }),
    ...(ua === undefined ? {} : { userAgent: ua }),
    requestId,
  };
}
