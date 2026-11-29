import { Module } from "@nestjs/common";

import { documentUploadModule } from "../shared/documents/upload-module.js";
import { SharedModule } from "../shared/shared.module.js";
import { HrmModule } from "../hrm/hrm.module.js";
import { EssController } from "./ess.controller.js";
import { EssLeaveController } from "./ess-leave.controller.js";
import { EssMeController } from "./ess-me.controller.js";
import { EssNotificationsController } from "./ess-notifications.controller.js";

/**
 * The ESS contract surface (spec `13` — P2-T11, employee-core §10):
 * `13` §1's Phase-2 subset mounted embedded inside the api under
 * `/bff/v1/` — the D13 ruling stands recorded: no separate
 * deployable, the BFF is a thin namespace riding the same app +
 * cookie-session auth as the platform web client (§4's same-origin
 * httpOnly + CSRF path — the OIDC token flow is a later card and
 * `AuthPrincipal`/`loadPrincipal` stay transport-agnostic for it).
 *
 * Thin by law (AGENTS.md's boundary rule): controllers + DTO mapping
 * ONLY — every route delegates to `hrm/` domain services through the
 * shared scope machinery; nothing here touches a table. The upload
 * pipeline's multer registration is the same factory HRM mounts —
 * identical engine + limits on both surfaces.
 */
@Module({
  imports: [SharedModule, HrmModule, documentUploadModule()],
  controllers: [
    EssController,
    EssMeController,
    EssLeaveController,
    EssNotificationsController,
  ],
})
export class BffModule {}
