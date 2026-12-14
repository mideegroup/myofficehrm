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
  memberAddBody,
  purgeBody,
  scopeGroupCreateBody,
  scopeGroupListQuery,
  scopeGroupPatchBody,
  uuidParam,
} from "./scope-group.dto.js";
import {
  ScopeGroupService,
  type ScopeGroupRequestMeta,
} from "./scope-group.service.js";
import { parseBody } from "../../shared/auth/auth.dto.js";

/**
 * The scope-group admin surface (`03` §3's `scope_group_id`, employee-
 * core §8 — P2-T8 scope-groups extension): named, reusable collections
 * of dept/location scope bounds — assign once, maintain centrally.
 *
 *   `GET    /scope-groups`            — list (`?view=list|archived|
 *                                       purged`; `scope-groups:read`)
 *   `GET    /scope-groups/:id`        — row + member bounds
 *   `POST   /scope-groups`            — create (`scope-groups:write`)
 *   `PATCH  /scope-groups/:id`        — rename/description/active
 *   `POST   /scope-groups/:id/members`            — add ONE bound
 *                                       ({departmentId|locationId})
 *   `DELETE /scope-groups/:id/members/:memberId`  — remove a bound
 *   Lifecycle — §10 reference profile: `POST :id/archive`
 *     (`scope-groups:archive`, user_roles-gated — a live grant still
 *     resolves through the group) / `:id/restore` (`:restore`) /
 *     `:id/purge` (`:purge` + reason) / `:id/unpurge` +
 *     `DELETE :id` (service-gated: system-administrator role +
 *     privilege/zero-refs per §10).
 */
@Controller("scope-groups")
export class ScopeGroupController {
  constructor(
    @Inject(ScopeGroupService) private readonly service: ScopeGroupService,
  ) {}

  @RequiresPermissions("scope-groups:read")
  @Get()
  async list(
    @CurrentUser() principal: AuthPrincipal,
    @Query() query: unknown,
    @Req() request: RequestWithId,
  ) {
    const q = parseBody(scopeGroupListQuery, query ?? {});
    return this.envelope(request, await this.service.list(q, principal));
  }

  @RequiresPermissions("scope-groups:read")
  @Get(":id")
  async get(@Param("id") id: string, @Req() request: RequestWithId) {
    return this.envelope(
      request,
      await this.service.get(parseBody(uuidParam, id)),
    );
  }

  @RequiresPermissions("scope-groups:write")
  @Post()
  async create(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(scopeGroupCreateBody, body);
    return this.envelope(
      request,
      await this.service.create(input, principal, meta(request)),
    );
  }

  @RequiresPermissions("scope-groups:write")
  @Patch(":id")
  async update(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(scopeGroupPatchBody, body);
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

  @RequiresPermissions("scope-groups:write")
  @Post(":id/members")
  async addMember(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    const input = parseBody(memberAddBody, body);
    return this.envelope(
      request,
      await this.service.addMember(
        parseBody(uuidParam, id),
        input,
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("scope-groups:write")
  @Delete(":id/members/:memberId")
  async removeMember(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Param("memberId") memberId: string,
    @Req() request: Request & RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.service.removeMember(
        parseBody(uuidParam, id),
        parseBody(uuidParam, memberId),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("scope-groups:archive")
  @Post(":id/archive")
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

  @RequiresPermissions("scope-groups:restore")
  @Post(":id/restore")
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

  @RequiresPermissions("scope-groups:purge")
  @Post(":id/purge")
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
        input,
        principal,
        meta(request),
      ),
    );
  }

  @Post(":id/unpurge")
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

  @Delete(":id")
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

  private envelope<T>(request: RequestWithId, result: T): DataEnvelope<T> {
    return { data: result, requestId: resolveRequestId(request) };
  }
}

function meta(request: Request): ScopeGroupRequestMeta {
  const ua = request.headers["user-agent"];
  const ip = request.ip;
  const requestId = resolveRequestId(request);
  return {
    ...(ip === undefined || ip === "" ? {} : { ip }),
    ...(ua === undefined ? {} : { userAgent: ua }),
    requestId,
  };
}
