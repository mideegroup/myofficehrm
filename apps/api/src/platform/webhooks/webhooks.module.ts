import { Module } from "@nestjs/common";

import { SharedModule } from "../../shared/shared.module.js";

import { WebhooksController } from "./webhooks.controller.js";

/** workflow-reporting §16.4 — platform REST webhook administration and
 *  delivery inspection. The security/transport/runtime implementation lives
 *  in shared/webhooks because job consumers and outbox dispatch reach it too. */
@Module({
  imports: [SharedModule],
  controllers: [WebhooksController],
})
export class WebhooksModule {}
