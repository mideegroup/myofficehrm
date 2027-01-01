import type { DataEnvelope } from "@myofficehrm/contracts";
import type { LookupDataReader } from "@myofficehrm/sdk";
import {
  Body,
  Controller,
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

import { parseBody } from "../../shared/auth/auth.dto.js";
import {
  CurrentUser,
  RequiresPermissions,
} from "../../shared/auth/decorators.js";
import type { AuthPrincipal } from "../../shared/auth/principal.js";
import {
  LOOKUP_DATA_READER,
  LookupDataListNotFoundError,
} from "../../shared/lookup-data/lookup-data.service.js";
import {
  resolveRequestId,
  type RequestWithId,
} from "../../shared/request-id/request-id.interceptor.js";

import {
  lookupDataLifecycleBody,
  lookupDataListCreateBody,
  lookupDataListListQuery,
  lookupDataListPatchBody,
  lookupDataValueCreateBody,
  lookupDataValueListQuery,
  lookupDataValuePatchBody,
  uuidParam,
} from "./lookup-data.dto.js";
import { lookupDataNotFound } from "./lookup-data.errors.js";
import {
  LookupDataService,
  type LookupDataRequestMeta,
} from "./lookup-data.service.js";

function envelope<T>(request: RequestWithId, data: T): DataEnvelope<T> {
  return { data, requestId: resolveRequestId(request) };
}

function meta(request: Request): LookupDataRequestMeta {
  const ip = request.ip;
  const userAgent = request.headers["user-agent"];
  return {
    ...(ip === undefined || ip === "" ? {} : { ip }),
    ...(userAgent === undefined ? {} : { userAgent }),
    requestId: resolveRequestId(request),
  };
}

function key(header: string | undefined): string | undefined {
  const trimmed = header?.trim();
  return trimmed === undefined || trimmed === "" ? undefined : trimmed;
}

/**
 * D27 Lookup Data — two authenticated runtime selection endpoints plus the
 * permission-gated central administration surface (`02` §10.2/§14.1).
 * Runtime picker reads deliberately require NO lookup-data administration
 * permission: consuming fields remain responsible for their own write/read
 * authorization. These are selection APIs, not historical label resolution.
 */
@Controller("lookup-data")
export class LookupDataController {
  constructor(
    @Inject(LookupDataService) private readonly service: LookupDataService,
    @Inject(LOOKUP_DATA_READER) private readonly reader: LookupDataReader,
  ) {}

  @Get("options/:listCode")
  async options(
    @Param("listCode") listCode: string,
    @Req() request: RequestWithId,
  ) {
    try {
      return envelope(request, await this.reader.getOptions(listCode));
    } catch (error) {
      if (error instanceof LookupDataListNotFoundError) {
        throw lookupDataNotFound("Lookup data list");
      }
      throw error;
    }
  }

  @Get("child-options/:parentListCode")
  async childOptions(
    @Param("parentListCode") parentListCode: string,
    @Req() request: RequestWithId,
  ) {
    try {
      return envelope(
        request,
        await this.reader.getChildOptions(parentListCode),
      );
    } catch (error) {
      if (error instanceof LookupDataListNotFoundError) {
        throw lookupDataNotFound("Lookup data list");
      }
      throw error;
    }
  }

  @RequiresPermissions("lookup-data:read")
  @Get("modules")
  async modules(@Req() request: RequestWithId) {
    return envelope(request, await this.service.listModules());
  }

  @RequiresPermissions("lookup-data:read")
  @Get("lists")
  async lists(@Query() query: unknown, @Req() request: RequestWithId) {
    return envelope(
      request,
      await this.service.listLists(
        parseBody(lookupDataListListQuery, query ?? {}),
      ),
    );
  }

  @RequiresPermissions("lookup-data:write")
  @Post("lists")
  async createList(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: unknown,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Req() request: Request & RequestWithId,
  ) {
    return envelope(
      request,
      await this.service.createList(
        parseBody(lookupDataListCreateBody, body),
        principal,
        meta(request),
        key(idempotencyKey),
      ),
    );
  }

  @RequiresPermissions("lookup-data:read")
  @Get("lists/:id")
  async list(@Param("id") id: string, @Req() request: RequestWithId) {
    return envelope(
      request,
      await this.service.getList(parseBody(uuidParam, id)),
    );
  }

  @RequiresPermissions("lookup-data:write")
  @Patch("lists/:id")
  async patchList(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    return envelope(
      request,
      await this.service.patchList(
        parseBody(uuidParam, id),
        parseBody(lookupDataListPatchBody, body),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("lookup-data:write")
  @Post("lists/:id/activate")
  async activateList(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    return envelope(
      request,
      await this.service.transitionList(
        parseBody(uuidParam, id),
        "activate",
        parseBody(lookupDataLifecycleBody, body),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("lookup-data:write")
  @Post("lists/:id/deactivate")
  async deactivateList(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    return envelope(
      request,
      await this.service.transitionList(
        parseBody(uuidParam, id),
        "deactivate",
        parseBody(lookupDataLifecycleBody, body),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("lookup-data:archive")
  @Post("lists/:id/archive")
  async archiveList(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    return envelope(
      request,
      await this.service.transitionList(
        parseBody(uuidParam, id),
        "archive",
        parseBody(lookupDataLifecycleBody, body),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("lookup-data:restore")
  @Post("lists/:id/restore")
  async restoreList(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    return envelope(
      request,
      await this.service.transitionList(
        parseBody(uuidParam, id),
        "restore",
        parseBody(lookupDataLifecycleBody, body),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("lookup-data:read")
  @Get("lists/:listId/values")
  async values(
    @Param("listId") listId: string,
    @Query() query: unknown,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      await this.service.listValues(
        parseBody(uuidParam, listId),
        parseBody(lookupDataValueListQuery, query ?? {}),
      ),
    );
  }

  @RequiresPermissions("lookup-data:write")
  @Post("lists/:listId/values")
  async createValue(
    @CurrentUser() principal: AuthPrincipal,
    @Param("listId") listId: string,
    @Body() body: unknown,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Req() request: Request & RequestWithId,
  ) {
    return envelope(
      request,
      await this.service.createValue(
        parseBody(uuidParam, listId),
        parseBody(lookupDataValueCreateBody, body),
        principal,
        meta(request),
        key(idempotencyKey),
      ),
    );
  }

  @RequiresPermissions("lookup-data:read")
  @Get("values/:id")
  async value(@Param("id") id: string, @Req() request: RequestWithId) {
    return envelope(
      request,
      await this.service.getValue(parseBody(uuidParam, id)),
    );
  }

  @RequiresPermissions("lookup-data:write")
  @Patch("values/:id")
  async patchValue(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    return envelope(
      request,
      await this.service.patchValue(
        parseBody(uuidParam, id),
        parseBody(lookupDataValuePatchBody, body),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("lookup-data:write")
  @Post("values/:id/activate")
  async activateValue(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    return envelope(
      request,
      await this.service.transitionValue(
        parseBody(uuidParam, id),
        "activate",
        parseBody(lookupDataLifecycleBody, body),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("lookup-data:write")
  @Post("values/:id/deactivate")
  async deactivateValue(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    return envelope(
      request,
      await this.service.transitionValue(
        parseBody(uuidParam, id),
        "deactivate",
        parseBody(lookupDataLifecycleBody, body),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("lookup-data:archive")
  @Post("values/:id/archive")
  async archiveValue(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    return envelope(
      request,
      await this.service.transitionValue(
        parseBody(uuidParam, id),
        "archive",
        parseBody(lookupDataLifecycleBody, body),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("lookup-data:restore")
  @Post("values/:id/restore")
  async restoreValue(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: Request & RequestWithId,
  ) {
    return envelope(
      request,
      await this.service.transitionValue(
        parseBody(uuidParam, id),
        "restore",
        parseBody(lookupDataLifecycleBody, body),
        principal,
        meta(request),
      ),
    );
  }
}
