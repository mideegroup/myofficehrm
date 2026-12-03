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
  WorkflowAdminService,
  type WorkflowRequestMeta,
} from "../../shared/workflows/workflow-admin.service.js";
import {
  WorkflowCoreService,
  type WorkflowRequestMeta as WorkflowCoreRequestMeta,
} from "../../shared/workflows/workflow-core.service.js";
import { parseBody } from "../auth/auth.dto.js";

import {
  isoDate,
  toWorkflowInstanceDto,
  toWorkflowTaskDto,
  uuidParam,
  workflowTasksQuerySchema,
} from "./workflows.dto.js";

function envelope<T>(request: RequestWithId, data: T): DataEnvelope<T> {
  return { data, requestId: resolveRequestId(request) };
}

function meta(request: RequestWithId): WorkflowRequestMeta {
  const ip = request.ip;
  const userAgent = request.headers["user-agent"];
  return {
    requestId: resolveRequestId(request),
    ...(ip === undefined || ip === "" ? {} : { ip }),
    ...(userAgent === undefined ? {} : { userAgent }),
  };
}

function definitionSummaryWire(row: {
  id: string;
  key: string;
  name: string;
  description: string | null;
  type: string;
  subjectType: string;
  createdAt: Date;
  updatedAt: Date;
  createdBy: string | null;
  deletedAt: Date | null;
  purgedAt: Date | null;
  latestVersion: number;
  draftVersion: unknown;
  publishedVersion: unknown;
}) {
  return {
    ...row,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    deletedAt: isoDate(row.deletedAt),
    purgedAt: isoDate(row.purgedAt),
  };
}

function definitionDetailWire(detail: {
  definition: {
    id: string;
    key: string;
    name: string;
    description: string | null;
    type: string;
    subjectType: string;
    createdAt: Date;
    updatedAt: Date;
    createdBy: string | null;
    deletedAt: Date | null;
    purgedAt: Date | null;
  };
  versions: Array<{
    id: string;
    version: number;
    status: string;
    schemaVersion: number;
    publishedAt: Date | null;
    publishedBy: string | null;
    createdAt: Date;
    updatedAt: Date;
    createdBy: string | null;
    deletedAt: Date | null;
    purgedAt: Date | null;
    content: unknown;
  }>;
}) {
  const definition = detail.definition;
  return {
    definition: {
      id: definition.id,
      key: definition.key,
      name: definition.name,
      description: definition.description,
      type: definition.type,
      subjectType: definition.subjectType,
      createdAt: definition.createdAt.toISOString(),
      updatedAt: definition.updatedAt.toISOString(),
      createdBy: definition.createdBy,
      deletedAt: isoDate(definition.deletedAt),
      purgedAt: isoDate(definition.purgedAt),
    },
    versions: detail.versions.map((version) => ({
      id: version.id,
      version: version.version,
      status: version.status,
      schemaVersion: version.schemaVersion,
      publishedAt: isoDate(version.publishedAt),
      publishedBy: version.publishedBy,
      createdAt: version.createdAt.toISOString(),
      updatedAt: version.updatedAt.toISOString(),
      createdBy: version.createdBy,
      deletedAt: isoDate(version.deletedAt),
      purgedAt: isoDate(version.purgedAt),
      content: version.content,
    })),
  };
}

/**
 * Workflow administration + runtime inspection. The two authorization
 * postures are intentionally disjoint on purpose: definition-admin routes
 * carry flat `workflow:*` keys; instance/task routes carry no flat key and
 * evaluate subject/task authority inside the core. `workflow:read` never
 * becomes runtime authority.
 */
@Controller("workflow")
export class WorkflowsController {
  constructor(
    @Inject(WorkflowCoreService) private readonly core: WorkflowCoreService,
    @Inject(WorkflowAdminService) private readonly admin: WorkflowAdminService,
  ) {}

  @RequiresPermissions("workflow:read")
  @Get("definitions/export")
  async exportDefinitions(
    @CurrentUser() principal: AuthPrincipal,
    @Req() request: RequestWithId,
  ) {
    return envelope(request, await this.admin.export(principal, meta(request)));
  }

  @RequiresPermissions("workflow:write")
  @Post("definitions/import")
  async importDefinitions(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: unknown,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      await this.admin.import(
        body,
        principal,
        meta(request),
        idempotencyKey?.trim() === "" ? undefined : idempotencyKey,
      ),
    );
  }

  @RequiresPermissions("workflow:read")
  @Post("definitions/validate")
  async validateDefinition(
    @Body() body: unknown,
    @Req() request: RequestWithId,
  ) {
    return envelope(request, await this.admin.validate(body));
  }

  @RequiresPermissions("workflow:read")
  @Get("definitions")
  async listDefinitions(
    @CurrentUser() principal: AuthPrincipal,
    @Query() query: unknown,
    @Req() request: RequestWithId,
  ) {
    const result = await this.admin.list(query, principal);
    return envelope(request, {
      ...result,
      items: result.items.map(definitionSummaryWire),
    });
  }

  @RequiresPermissions("workflow:write")
  @Post("definitions")
  async createDefinition(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: unknown,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      definitionDetailWire(
        await this.admin.create(
          body,
          principal,
          meta(request),
          idempotencyKey?.trim() === "" ? undefined : idempotencyKey,
        ),
      ),
    );
  }

  @RequiresPermissions("workflow:read")
  @Get("definitions/:id")
  async getDefinition(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      definitionDetailWire(
        await this.admin.get(parseBody(uuidParam, id), principal),
      ),
    );
  }

  @RequiresPermissions("workflow:write")
  @Patch("definitions/:id")
  async patchDefinition(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      definitionDetailWire(
        await this.admin.patch(
          parseBody(uuidParam, id),
          body,
          principal,
          meta(request),
        ),
      ),
    );
  }

  @RequiresPermissions("workflow:write")
  @Post("definitions/:id/revise")
  async reviseDefinition(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      definitionDetailWire(
        await this.admin.revise(
          parseBody(uuidParam, id),
          body,
          principal,
          meta(request),
          idempotencyKey?.trim() === "" ? undefined : idempotencyKey,
        ),
      ),
    );
  }

  @RequiresPermissions("workflow:publish")
  @Post("definitions/:id/publish")
  async publishDefinition(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      definitionDetailWire(
        await this.admin.publish(
          parseBody(uuidParam, id),
          principal,
          meta(request),
        ),
      ),
    );
  }

  @RequiresPermissions("workflow:publish")
  @Post("definitions/:id/unpublish")
  async unpublishDefinition(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      definitionDetailWire(
        await this.admin.unpublish(
          parseBody(uuidParam, id),
          principal,
          meta(request),
        ),
      ),
    );
  }

  @RequiresPermissions("workflow:archive")
  @Post("definitions/:id/archive")
  async archiveDefinition(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      definitionDetailWire(
        await this.admin.archive(
          parseBody(uuidParam, id),
          principal,
          meta(request),
        ),
      ),
    );
  }

  @RequiresPermissions("workflow:restore")
  @Post("definitions/:id/restore")
  async restoreDefinition(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      definitionDetailWire(
        await this.admin.restore(
          parseBody(uuidParam, id),
          principal,
          meta(request),
        ),
      ),
    );
  }

  @RequiresPermissions("workflow:purge")
  @Post("definitions/:id/purge")
  async purgeDefinition(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      definitionDetailWire(
        await this.admin.purge(
          parseBody(uuidParam, id),
          body,
          principal,
          meta(request),
        ),
      ),
    );
  }

  @RequiresPermissions("workflow:purge")
  @Post("definitions/:id/unpurge")
  async unpurgeDefinition(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      definitionDetailWire(
        await this.admin.unpurge(
          parseBody(uuidParam, id),
          principal,
          meta(request),
        ),
      ),
    );
  }

  @RequiresPermissions("workflow:hard-delete")
  @Delete("definitions/:id")
  async hardDeleteDefinition(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      await this.admin.hardDelete(
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  @Get("instances/:id")
  async getInstance(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    const { instance, tasks } = await this.core.getInstance(
      principal,
      parseBody(uuidParam, id),
    );
    return envelope(request, {
      item: toWorkflowInstanceDto(instance),
      tasks: tasks.map(toWorkflowTaskDto),
    });
  }

  @Get("tasks")
  async listTasks(
    @CurrentUser() principal: AuthPrincipal,
    @Query() query: unknown,
    @Req() request: RequestWithId,
  ) {
    const parsed = parseBody(workflowTasksQuerySchema, query);
    const result = await this.core.listAuthorizedTasks(principal, {
      status: parsed.status,
      assigneeEmployeeId: parsed.assignee,
      cursor: parsed.cursor,
      limit: parsed.limit,
    });
    return envelope(request, {
      items: result.items.map((row) => ({
        ...toWorkflowTaskDto(row.task),
        instance: toWorkflowInstanceDto(row.instance),
      })),
      nextCursor: result.nextCursor,
    });
  }

  @Post("tasks/:id/complete")
  async completeTask(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    const result = await this.core.completeTaskForActor(
      parseBody(uuidParam, id),
      {
        actor: principal,
        // meta() conditionally omits absent values at runtime; the core's
        // narrower exactOptional type is therefore already satisfied.
        meta: meta(request) as WorkflowCoreRequestMeta,
      },
    );
    return envelope(request, {
      task: toWorkflowTaskDto(result.task),
      instance: toWorkflowInstanceDto(result.instance),
    });
  }
}
