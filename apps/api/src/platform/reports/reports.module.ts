import { Module } from "@nestjs/common";

import { SharedModule } from "../../shared/shared.module.js";

import { ReportsController } from "./reports.controller.js";

/**
 * The report module home (P5-T8 — workflow-reporting §15): the HTTP
 * surface only. The execution engine + definition administration live in
 * `shared/reporting/` (`ReportService`/`ReportAdminService`, exported by
 * SharedModule) because the element matrix denies `hrm → platform` — the
 * export job consumer reaches the same engine through the shared seam;
 * this module owns only the platform REST routes.
 */
@Module({
  imports: [SharedModule],
  controllers: [ReportsController],
})
export class ReportsModule {}
