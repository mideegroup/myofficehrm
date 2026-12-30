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

import { CurrentUser, RequiresPermissions } from "../shared/auth/decorators.js";
import type { AuthPrincipal } from "../shared/auth/principal.js";
import {
  resolveRequestId,
  type RequestWithId,
} from "../shared/request-id/request-id.interceptor.js";

import {
  createDashboardBodySchema,
  createMenuBodySchema,
  createThemeBodySchema,
  listDashboardsQuerySchema,
  listMenusQuerySchema,
  listThemesQuerySchema,
  menuCancelEditBodySchema,
  menuPurgeBodySchema,
  menuTransitionBodySchema,
  menuVisibilityBodySchema,
  patchDashboardBodySchema,
  patchMenuBodySchema,
  patchThemeBodySchema,
  purgeBodySchema,
  renameMenuBodySchema,
  validateDashboardBodySchema,
  validateMenuBodySchema,
  validateThemeBodySchema,
} from "./studio-builders.dto.js";
import { StudioDashboardsService } from "./studio-dashboards.service.js";
import { parseFormInput, uuidOrNotFound } from "./studio-forms.dto.js";
import { StudioMenusService } from "./studio-menus.service.js";
import { StudioThemesService } from "./studio-themes.service.js";
import { studioDefNotFound } from "./studio.errors.js";

function envelope<T>(request: RequestWithId, data: T): DataEnvelope<T> {
  return { data, requestId: resolveRequestId(request) };
}
function idParam(id: string): string {
  return uuidOrNotFound(id, studioDefNotFound);
}

@Controller("studio/menus")
export class StudioMenusController {
  constructor(
    @Inject(StudioMenusService) private readonly defs: StudioMenusService,
  ) {}
  @RequiresPermissions("studio:read")
  @Get()
  async list(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: unknown,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      await this.defs.list(parseFormInput(listMenusQuerySchema, query), actor),
    );
  }
  @RequiresPermissions("studio:write")
  @Post()
  async create(
    @CurrentUser() actor: AuthPrincipal,
    @Body() body: unknown,
    @Headers("idempotency-key") idem: string | undefined,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      await this.defs.create(
        parseFormInput(createMenuBodySchema, body),
        actor,
        idem,
      ),
    );
  }
  @RequiresPermissions("studio:write")
  @Post("validate")
  async validate(
    @CurrentUser() actor: AuthPrincipal,
    @Body() body: unknown,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      await this.defs.validateDraft(
        parseFormInput(validateMenuBodySchema, body),
        actor,
      ),
    );
  }
  @RequiresPermissions("studio:read")
  @Get(":id")
  async get(
    @CurrentUser() actor: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(request, await this.defs.get(idParam(id), actor));
  }
  @RequiresPermissions("studio:write")
  @Patch(":id")
  async patch(
    @CurrentUser() actor: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      await this.defs.patch(
        idParam(id),
        parseFormInput(patchMenuBodySchema, body),
        actor,
      ),
    );
  }
  @RequiresPermissions("studio:write")
  @Post(":id/rename")
  async rename(
    @CurrentUser() actor: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      await this.defs.rename(
        idParam(id),
        parseFormInput(renameMenuBodySchema, body),
        actor,
      ),
    );
  }
  @RequiresPermissions("studio:write")
  @Post(":id/edit")
  async edit(
    @CurrentUser() actor: AuthPrincipal,
    @Param("id") id: string,
    @Headers("idempotency-key") idem: string | undefined,
    @Req() request: RequestWithId,
  ) {
    return envelope(request, await this.defs.edit(idParam(id), actor, idem));
  }
  @RequiresPermissions("studio:write")
  @Post(":id/cancel-edit")
  async cancelEdit(
    @CurrentUser() actor: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: RequestWithId,
  ) {
    const input = parseFormInput(menuCancelEditBodySchema, body ?? {});
    return envelope(
      request,
      await this.defs.cancelEdit(idParam(id), actor, input),
    );
  }
  @RequiresPermissions("studio:publish")
  @Post(":id/publish")
  async publish(
    @CurrentUser() actor: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: RequestWithId,
  ) {
    const input = parseFormInput(menuTransitionBodySchema, body ?? {});
    return envelope(
      request,
      await this.defs.publish(idParam(id), actor, input),
    );
  }
  @RequiresPermissions("studio:publish")
  @Post(":id/unpublish")
  async unpublish(
    @CurrentUser() actor: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: RequestWithId,
  ) {
    const input = parseFormInput(menuTransitionBodySchema, body ?? {});
    return envelope(
      request,
      await this.defs.unpublish(idParam(id), actor, input),
    );
  }
  @RequiresPermissions("studio:archive")
  @Post(":id/archive")
  async archive(
    @CurrentUser() actor: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: RequestWithId,
  ) {
    const input = parseFormInput(menuTransitionBodySchema, body ?? {});
    return envelope(
      request,
      await this.defs.archive(idParam(id), actor, input),
    );
  }
  @RequiresPermissions("studio:restore")
  @Post(":id/restore")
  async restore(
    @CurrentUser() actor: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: RequestWithId,
  ) {
    const input = parseFormInput(menuVisibilityBodySchema, body ?? {});
    return envelope(
      request,
      await this.defs.restore(idParam(id), actor, input.name, input),
    );
  }
  @RequiresPermissions("studio:purge")
  @Post(":id/purge")
  async purge(
    @CurrentUser() actor: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: RequestWithId,
  ) {
    const input = parseFormInput(menuPurgeBodySchema, body);
    return envelope(
      request,
      await this.defs.purge(idParam(id), actor, input.reason, input),
    );
  }
  @RequiresPermissions("studio:purge")
  @Post(":id/unpurge")
  async unpurge(
    @CurrentUser() actor: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: RequestWithId,
  ) {
    const input = parseFormInput(menuVisibilityBodySchema, body ?? {});
    return envelope(
      request,
      await this.defs.unpurge(idParam(id), actor, input.name, input),
    );
  }
  @RequiresPermissions("studio:hard-delete")
  @Delete(":id")
  async hardDelete(
    @CurrentUser() actor: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(request, await this.defs.hardDelete(idParam(id), actor));
  }
}

@Controller("studio/dashboards")
export class StudioDashboardsController {
  constructor(
    @Inject(StudioDashboardsService)
    private readonly defs: StudioDashboardsService,
  ) {}
  @RequiresPermissions("studio:read")
  @Get()
  async list(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: unknown,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      await this.defs.list(
        parseFormInput(listDashboardsQuerySchema, query),
        actor,
      ),
    );
  }
  @RequiresPermissions("studio:write")
  @Post()
  async create(
    @CurrentUser() actor: AuthPrincipal,
    @Body() body: unknown,
    @Headers("idempotency-key") idem: string | undefined,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      await this.defs.create(
        parseFormInput(createDashboardBodySchema, body),
        actor,
        idem,
      ),
    );
  }
  @RequiresPermissions("studio:write")
  @Post("validate")
  async validate(
    @CurrentUser() actor: AuthPrincipal,
    @Body() body: unknown,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      await this.defs.validateDraft(
        parseFormInput(validateDashboardBodySchema, body),
        actor,
      ),
    );
  }
  @RequiresPermissions("studio:read")
  @Get(":id")
  async get(
    @CurrentUser() actor: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(request, await this.defs.get(idParam(id), actor));
  }
  @RequiresPermissions("studio:write")
  @Patch(":id")
  async patch(
    @CurrentUser() actor: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      await this.defs.patch(
        idParam(id),
        parseFormInput(patchDashboardBodySchema, body),
        actor,
      ),
    );
  }
  @RequiresPermissions("studio:write")
  @Post(":id/revise")
  async revise(
    @CurrentUser() actor: AuthPrincipal,
    @Param("id") id: string,
    @Headers("idempotency-key") idem: string | undefined,
    @Req() request: RequestWithId,
  ) {
    return envelope(request, await this.defs.revise(idParam(id), actor, idem));
  }
  @RequiresPermissions("studio:publish")
  @Post(":id/publish")
  async publish(
    @CurrentUser() actor: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(request, await this.defs.publish(idParam(id), actor));
  }
  @RequiresPermissions("studio:publish")
  @Post(":id/unpublish")
  async unpublish(
    @CurrentUser() actor: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(request, await this.defs.unpublish(idParam(id), actor));
  }
  @RequiresPermissions("studio:archive")
  @Post(":id/archive")
  async archive(
    @CurrentUser() actor: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(request, await this.defs.archive(idParam(id), actor));
  }
  @RequiresPermissions("studio:restore")
  @Post(":id/restore")
  async restore(
    @CurrentUser() actor: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(request, await this.defs.restore(idParam(id), actor));
  }
  @RequiresPermissions("studio:purge")
  @Post(":id/purge")
  async purge(
    @CurrentUser() actor: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: RequestWithId,
  ) {
    const input = parseFormInput(purgeBodySchema, body);
    return envelope(
      request,
      await this.defs.purge(idParam(id), actor, input.reason),
    );
  }
  @RequiresPermissions("studio:purge")
  @Post(":id/unpurge")
  async unpurge(
    @CurrentUser() actor: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(request, await this.defs.unpurge(idParam(id), actor));
  }
  @RequiresPermissions("studio:hard-delete")
  @Delete(":id")
  async hardDelete(
    @CurrentUser() actor: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(request, await this.defs.hardDelete(idParam(id), actor));
  }
}

@Controller("studio/themes")
export class StudioThemesController {
  constructor(
    @Inject(StudioThemesService)
    private readonly defs: StudioThemesService,
  ) {}
  @RequiresPermissions("studio:read")
  @Get()
  async list(
    @CurrentUser() actor: AuthPrincipal,
    @Query() query: unknown,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      await this.defs.list(parseFormInput(listThemesQuerySchema, query), actor),
    );
  }
  @RequiresPermissions("studio:write")
  @Post()
  async create(
    @CurrentUser() actor: AuthPrincipal,
    @Body() body: unknown,
    @Headers("idempotency-key") idem: string | undefined,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      await this.defs.create(
        parseFormInput(createThemeBodySchema, body),
        actor,
        idem,
      ),
    );
  }
  @RequiresPermissions("studio:write")
  @Post("validate")
  async validate(
    @CurrentUser() actor: AuthPrincipal,
    @Body() body: unknown,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      await this.defs.validateDraft(
        parseFormInput(validateThemeBodySchema, body),
        actor,
      ),
    );
  }
  @RequiresPermissions("studio:read")
  @Get(":id")
  async get(
    @CurrentUser() actor: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(request, await this.defs.get(idParam(id), actor));
  }
  @RequiresPermissions("studio:write")
  @Patch(":id")
  async patch(
    @CurrentUser() actor: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      await this.defs.patch(
        idParam(id),
        parseFormInput(patchThemeBodySchema, body),
        actor,
      ),
    );
  }
  @RequiresPermissions("studio:publish")
  @Post(":id/apply")
  async apply(
    @CurrentUser() actor: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(request, await this.defs.apply(idParam(id), actor));
  }

  @RequiresPermissions("studio:write")
  @Post(":id/revise")
  async revise(
    @CurrentUser() actor: AuthPrincipal,
    @Param("id") id: string,
    @Headers("idempotency-key") idem: string | undefined,
    @Req() request: RequestWithId,
  ) {
    return envelope(request, await this.defs.revise(idParam(id), actor, idem));
  }
  @RequiresPermissions("studio:publish")
  @Post(":id/publish")
  async publish(
    @CurrentUser() actor: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(request, await this.defs.publish(idParam(id), actor));
  }
  @RequiresPermissions("studio:publish")
  @Post(":id/unpublish")
  async unpublish(
    @CurrentUser() actor: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(request, await this.defs.unpublish(idParam(id), actor));
  }
  @RequiresPermissions("studio:archive")
  @Post(":id/archive")
  async archive(
    @CurrentUser() actor: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(request, await this.defs.archive(idParam(id), actor));
  }
  @RequiresPermissions("studio:restore")
  @Post(":id/restore")
  async restore(
    @CurrentUser() actor: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(request, await this.defs.restore(idParam(id), actor));
  }
  @RequiresPermissions("studio:purge")
  @Post(":id/purge")
  async purge(
    @CurrentUser() actor: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: RequestWithId,
  ) {
    const input = parseFormInput(purgeBodySchema, body);
    return envelope(
      request,
      await this.defs.purge(idParam(id), actor, input.reason),
    );
  }
  @RequiresPermissions("studio:purge")
  @Post(":id/unpurge")
  async unpurge(
    @CurrentUser() actor: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(request, await this.defs.unpurge(idParam(id), actor));
  }
  @RequiresPermissions("studio:hard-delete")
  @Delete(":id")
  async hardDelete(
    @CurrentUser() actor: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(request, await this.defs.hardDelete(idParam(id), actor));
  }
}
