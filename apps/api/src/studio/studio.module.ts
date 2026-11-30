import { Module } from "@nestjs/common";

import { SharedModule } from "../shared/shared.module.js";
import { StudioFieldsController } from "./studio-fields.controller.js";
import { StudioFieldsService } from "./studio-fields.service.js";
import { StudioFormsController } from "./studio-forms.controller.js";
import { StudioFormsService } from "./studio-forms.service.js";

/** Configuration-layer bucket — P4-T4's custom-field atom surface plus
 *  P4-T5's first composite-definition write surface. */
@Module({
  imports: [SharedModule],
  controllers: [StudioFieldsController, StudioFormsController],
  providers: [StudioFieldsService, StudioFormsService],
  exports: [StudioFieldsService, StudioFormsService],
})
export class StudioModule {}
