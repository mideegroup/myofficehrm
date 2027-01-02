import { Module } from "@nestjs/common";

import { SharedModule } from "../../shared/shared.module.js";

import { LookupDataController } from "./lookup-data.controller.js";
import { LookupDataService } from "./lookup-data.service.js";

/** D27 central Lookup Data — runtime selection + tenant administration.
 *  Query primitives live in db-business, the SDK reader implementation and
 *  persistence seam in shared/lookup-data, and this module owns only the
 *  platform REST/application service edge. */
@Module({
  imports: [SharedModule],
  controllers: [LookupDataController],
  providers: [LookupDataService],
})
export class LookupDataModule {}
