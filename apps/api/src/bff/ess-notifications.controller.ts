import type { DataEnvelope } from "@myofficehrm/contracts";
import {
  Controller,
  Get,
  Inject,
  Param,
  Post,
  Query,
  Req,
} from "@nestjs/common";

import { CurrentUser } from "../shared/auth/decorators.js";
import type { AuthPrincipal } from "../shared/auth/principal.js";
import {
  resolveRequestId,
  type RequestWithId,
} from "../shared/request-id/request-id.interceptor.js";
import { NotificationsService } from "../hrm/notifications/notifications.service.js";
import { essNotificationsQuery, parseBody, uuidParam } from "./ess.dto.js";

/**
 * The ESS notifications surface (P3-T8 — spec `13` §1's canon rows,
 * `03` §8's in-app channel): thin like every BFF mount — zod at the
 * edge, `NotificationsService` owns the own-bind + read-state gate.
 *
 *   `GET  /bff/v1/notifications`        — the caller's own feed,
 *     newest-first cursor page; `?unread=true` is the
 *     `notifications_tenant_user_unread_idx` partial-index read. A
 *     foreign id is unreachable by construction (`userId` binds
 *     server-side).
 *   `POST /bff/v1/notifications/{id}/read` — own + unread → `readAt
 *     = now()`; an already-read row answers unchanged (idempotent);
 *     a foreign or unknown id → 404 (existence disclosure stays
 *     closed).
 */
@Controller("bff/v1")
export class EssNotificationsController {
  constructor(
    @Inject(NotificationsService)
    private readonly notifications: NotificationsService,
  ) {}

  @Get("notifications")
  async listNotifications(
    @CurrentUser() principal: AuthPrincipal,
    @Query() query: unknown,
    @Req() request: RequestWithId,
  ) {
    const q = parseBody(essNotificationsQuery, query ?? {});
    return this.envelope(
      request,
      await this.notifications.listOwnNotifications(
        {
          ...(q.cursor === undefined ? {} : { cursor: q.cursor }),
          ...(q.limit === undefined ? {} : { limit: q.limit }),
          ...(q.unread === undefined ? {} : { unread: q.unread === "true" }),
        },
        principal,
      ),
    );
  }

  @Post("notifications/:id/read")
  async markNotificationRead(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return this.envelope(
      request,
      await this.notifications.markOwnNotificationRead(
        parseBody(uuidParam, id),
        principal,
      ),
    );
  }

  private envelope<T>(request: RequestWithId, result: T): DataEnvelope<T> {
    return { data: result, requestId: resolveRequestId(request) };
  }
}
