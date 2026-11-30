import { Module } from "@nestjs/common";

import { SharedModule } from "../shared/shared.module.js";
import { StudioFieldsController } from "./studio-fields.controller.js";
import { StudioFieldsService } from "./studio-fields.service.js";

/** Configuration-layer bucket — P4-T4's first content: the custom-field
 *  atom admin surface. Composite def surfaces land in P4-T5+ and compose
 *  the same shared engine seam. */
@Module({
  imports: [SharedModule],
  controllers: [StudioFieldsController],
  providers: [StudioFieldsService],
  exports: [StudioFieldsService],
})
export class StudioModule {}
