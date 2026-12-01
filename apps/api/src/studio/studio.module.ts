import { Module } from "@nestjs/common";

import { SharedModule } from "../shared/shared.module.js";
import {
  StudioDashboardsController,
  StudioMenusController,
  StudioThemesController,
} from "./studio-builders.controller.js";
import { StudioDashboardsService } from "./studio-dashboards.service.js";
import { StudioFileObjectReferences } from "./studio-file-object-references.js";
import { StudioMenusService } from "./studio-menus.service.js";
import { StudioThemesService } from "./studio-themes.service.js";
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
    StudioMenusController,
    StudioDashboardsController,
    StudioThemesController,
    StudioSurfaceController,
    StudioDefinitionsController,
  ],
  providers: [
    StudioFieldsService,
    StudioFormsService,
    StudioMenusService,
    StudioDashboardsService,
    StudioFileObjectReferences,
    StudioThemesService,
    StudioLayoutService,
    StudioDefinitionsService,
  ],
  exports: [StudioFieldsService, StudioFormsService],
})
export class StudioModule {}
