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
  WebhookService,
  type WebhookRequestMeta,
} from "../../shared/webhooks/webhook.service.js";
import { parseBody } from "../../shared/auth/auth.dto.js";

import { deliveryWire, subscriptionWire, uuidParam } from "./webhooks.dto.js";

function envelope<T>(request: RequestWithId, data: T): DataEnvelope<T> {
  return { data, requestId: resolveRequestId(request) };
}

function meta(request: RequestWithId): WebhookRequestMeta {
  const ip = request.ip;
  const userAgent = request.headers["user-agent"];
  return {
    requestId: resolveRequestId(request),
    ...(ip === undefined || ip === "" ? {} : { ip }),
    ...(userAgent === undefined ? {} : { userAgent }),
  };
}

/** workflow-reporting §16.4 — the webhook administration/inspection surface.
 *  Platform REST only; nothing here enters the ESS BFF. */
@Controller("webhooks")
export class WebhooksController {
  constructor(
    @Inject(WebhookService) private readonly webhooks: WebhookService,
  ) {}

  @RequiresPermissions("webhook:read")
  @Get("subscriptions")
  async listSubscriptions(
    @CurrentUser() principal: AuthPrincipal,
    @Query() query: unknown,
    @Req() request: RequestWithId,
  ) {
    const result = await this.webhooks.list(query, principal);
    return envelope(request, {
      ...result,
      items: result.items.map(subscriptionWire),
    });
  }

  @RequiresPermissions("webhook:write")
  @Post("subscriptions")
  async createSubscription(
    @CurrentUser() principal: AuthPrincipal,
    @Body() body: unknown,
    @Headers("idempotency-key") idempotencyKey: string | undefined,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      subscriptionWire(
        await this.webhooks.create(
          body,
          principal,
          meta(request),
          idempotencyKey?.trim() === "" ? undefined : idempotencyKey,
        ),
      ),
    );
  }

  @RequiresPermissions("webhook:read")
  @Get("subscriptions/:id")
  async getSubscription(
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      subscriptionWire(await this.webhooks.get(parseBody(uuidParam, id))),
    );
  }

  @RequiresPermissions("webhook:write")
  @Patch("subscriptions/:id")
  async patchSubscription(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      subscriptionWire(
        await this.webhooks.patch(
          parseBody(uuidParam, id),
          body,
          principal,
          meta(request),
        ),
      ),
    );
  }

  @RequiresPermissions("webhook:write")
  @Post("subscriptions/:id/activate")
  async activateSubscription(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      subscriptionWire(
        await this.webhooks.activate(
          parseBody(uuidParam, id),
          principal,
          meta(request),
        ),
      ),
    );
  }

  @RequiresPermissions("webhook:write")
  @Post("subscriptions/:id/deactivate")
  async deactivateSubscription(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      subscriptionWire(
        await this.webhooks.deactivate(
          parseBody(uuidParam, id),
          principal,
          meta(request),
        ),
      ),
    );
  }

  @RequiresPermissions("webhook:write")
  @Post("subscriptions/:id/rotate-secret")
  async rotateSecret(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      subscriptionWire(
        await this.webhooks.rotateSecret(
          parseBody(uuidParam, id),
          principal,
          meta(request),
        ),
      ),
    );
  }

  @RequiresPermissions("webhook:archive")
  @Post("subscriptions/:id/archive")
  async archiveSubscription(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      subscriptionWire(
        await this.webhooks.archive(
          parseBody(uuidParam, id),
          principal,
          meta(request),
        ),
      ),
    );
  }

  @RequiresPermissions("webhook:restore")
  @Post("subscriptions/:id/restore")
  async restoreSubscription(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      subscriptionWire(
        await this.webhooks.restore(
          parseBody(uuidParam, id),
          principal,
          meta(request),
        ),
      ),
    );
  }

  @RequiresPermissions("webhook:purge")
  @Post("subscriptions/:id/purge")
  async purgeSubscription(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      subscriptionWire(
        await this.webhooks.purge(
          parseBody(uuidParam, id),
          body,
          principal,
          meta(request),
        ),
      ),
    );
  }

  @RequiresPermissions("webhook:purge")
  @Post("subscriptions/:id/unpurge")
  async unpurgeSubscription(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      subscriptionWire(
        await this.webhooks.unpurge(
          parseBody(uuidParam, id),
          principal,
          meta(request),
        ),
      ),
    );
  }

  @RequiresPermissions("webhook:hard-delete")
  @Delete("subscriptions/:id")
  async hardDeleteSubscription(
    @CurrentUser() principal: AuthPrincipal,
    @Param("id") id: string,
    @Req() request: RequestWithId,
  ) {
    return envelope(
      request,
      await this.webhooks.hardDelete(
        parseBody(uuidParam, id),
        principal,
        meta(request),
      ),
    );
  }

  @RequiresPermissions("webhook:read")
  @Get("subscriptions/:id/deliveries")
  async listDeliveries(
    @Param("id") id: string,
    @Query() query: unknown,
    @Req() request: RequestWithId,
  ) {
    const result = await this.webhooks.listDeliveries(
      parseBody(uuidParam, id),
      query,
    );
    return envelope(request, {
      ...result,
      items: result.items.map(deliveryWire),
    });
  }

  @RequiresPermissions("webhook:read")
  @Get("deliveries/:id")
  async getDelivery(@Param("id") id: string, @Req() request: RequestWithId) {
    return envelope(
      request,
      deliveryWire(await this.webhooks.getDelivery(parseBody(uuidParam, id))),
    );
  }
}
