import { Module } from "@nestjs/common";

import { SharedModule } from "../../shared/shared.module.js";

import { WorkflowsController } from "./workflows.controller.js";

/**
 * The workflow module home (P3-T4 — leave.md §7): the inspection
 * controller + module registration only. The engine lives in
 * `shared/workflows/` (`WorkflowCoreService`/`WorkflowRepository`,
 * exported by SharedModule) because the element matrix denies
 * `hrm → platform` — the domain buckets' write txs mint/decide
 * through the shared seam; this module owns only the HTTP surface.
 */
@Module({
  imports: [SharedModule],
  controllers: [WorkflowsController],
})
export class WorkflowsModule {}
