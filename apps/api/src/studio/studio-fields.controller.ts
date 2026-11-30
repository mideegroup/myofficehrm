import type { DataEnvelope } from "@myofficehrm/contracts";
import {
  Body,
  Controller,
  Delete,
  Get,
  Headers,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Req,
} from "@nestjs/common";
import type { Request } from "express";

import { CurrentUser, RequiresPermissions } from "../shared/auth/decorators.js";
import type { AuthPrincipal } from "../shared/auth/principal.js";
import {
  resolveRequestId,
  type RequestWithId,
} from "../shared/request-id/request-id.interceptor.js";
import {
  createFieldBody,
  listFieldsQuery,
  parseBody,
  patchFieldBody,
  purgeFieldBody,
  uuidParam,
} from "./studio-fields.dto.js";
import {
  StudioFieldsService,
  type StudioRequestMeta,
} from "./studio-fields.service.js";

function meta(request: Request & RequestWithId): StudioRequestMeta {
  const ip = request.ip;
  const userAgent = request.headers["user-agent"];
  return {
    requestId: resolveRequestId(request),
    ...(ip === undefined || ip === "" ? {} : { ip }),
    ...(userAgent === undefined ? {} : { userAgent }),
  };
}

function envelope<T>(request: RequestWithId, data: T): DataEnvelope<T> {
  return { data, requestId: resolveRequestId(request) };
}

/** `/studio/fields` — config-engine §10.1's custom-field atom surface.
 *  Every route carries its §9.1 key server-side; lifecycle verbs are
 *  routes, never PATCHable state flags. */
@Controller("studio/fields")
export class StudioFieldsController {
  constructor(
    @Inject(StudioFieldsService) private readonly fields: StudioFieldsService,
  ) {}

  @RequiresPermissions("studio:read")
  @Get()
  async list(
    @CurrentUser() principal: AuthPrincipal,
    @Query() query: unknown,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      await this.fields.list(parseBody(listFieldsQuery, query), principal),
    );
  }

  @RequiresPermissions("studio:write")
  @Post()
  async create(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: unknown,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Req() request: Request & RequestWithId,
  ) {
    return envelope(
      request,
      await this.fields.create(
        parseBody(createFieldBody, body),
        idempotencyKey,
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("studio:read")
  @Get(":id")
  async get(@Param("id") id: string, @Req() request: RequestWithId) {
    return envelope(request, await this.fields.get(parseBody(uuidParam, id)));
  }

  @RequiresPermissions("studio:write")
  @Patch(":id")
  async patch(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    return envelope(
      request,
      await this.fields.patch(
        parseBody(uuidParam, id),
        parseBody(patchFieldBody, body),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("studio:write")
  @Post(":id/deactivate")
  async deactivate(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: Request & RequestWithId,
  ) {
    return envelope(
      request,
      await this.fields.deactivate(
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("studio:write")
  @Post(":id/activate")
  async activate(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: Request & RequestWithId,
  ) {
    return envelope(
      request,
      await this.fields.activate(
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("studio:archive")
  @Post(":id/archive")
  async archive(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: Request & RequestWithId,
  ) {
    return envelope(
      request,
      await this.fields.archive(
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("studio:restore")
  @Post(":id/restore")
  async restore(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: Request & RequestWithId,
  ) {
    return envelope(
      request,
      await this.fields.restore(
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("studio:purge")
  @Post(":id/purge")
  async purge(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    return envelope(
      request,
      await this.fields.purge(
        parseBody(uuidParam, id),
        parseBody(purgeFieldBody, body).reason,
        principal,
        meta(request),
      ),
    );
  }

  /** §10.1 exposes unpurge but §9.1 mints no separate key — purge
   *  authority governs the purged-state pair. */
  @RequiresPermissions("studio:purge")
  @Post(":id/unpurge")
  async unpurge(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: Request & RequestWithId,
  ) {
    return envelope(
      request,
      await this.fields.unpurge(
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("studio:hard-delete")
  @Delete(":id")
  async hardDelete(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: Request & RequestWithId,
  ) {
    return envelope(
      request,
      await this.fields.hardDelete(
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }
}
