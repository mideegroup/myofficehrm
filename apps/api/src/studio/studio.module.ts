import { Module } from "@nestjs/common";

import { SharedModule } from "../shared/shared.module.js";
import { StudioDefinitionsController } from "./studio-definitions.controller.js";
import { StudioDefinitionsService } from "./studio-definitions.service.js";
import { StudioFieldsController } from "./studio-fields.controller.js";
import { StudioFieldsService } from "./studio-fields.service.js";
import { StudioFormsController } from "./studio-forms.controller.js";
import { StudioFormsService } from "./studio-forms.service.js";
import { StudioLayoutService } from "./studio-layout.service.js";
import { StudioSurfaceController } from "./studio-surface.controller.js";

/** Configuration-layer bucket — custom-field atoms, form lifecycle writes,
 *  the admin registry/resolve surface, layout selection, and portable
 *  definition export/import. */
@Module({
  imports: [SharedModule],
  controllers: [
    StudioFieldsController,
    StudioFormsController,
    StudioSurfaceController,
    StudioDefinitionsController,
  ],
  providers: [
    StudioFieldsService,
    StudioFormsService,
    StudioLayoutService,
    StudioDefinitionsService,
  ],
  exports: [StudioFieldsService, StudioFormsService],
})
export class StudioModule {}
