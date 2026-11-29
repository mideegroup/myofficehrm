import { Module } from "@nestjs/common";

import { CatalogModule } from "./catalog/catalog.module.js";
import { JobConsumersService } from "./hrm/jobs/job-consumers.service.js";
import { HrmModule } from "./hrm/hrm.module.js";
import { LeaveSweepsService } from "./hrm/leave/leave-sweeps.service.js";
import { JobRunnerService } from "./shared/jobs/job-runner.service.js";
import { SharedModule } from "./shared/shared.module.js";

/**
 * The job-runner module (P2-T9, adr/0007 cond 11) — composition-root
 * wiring rather than `shared/` (shared may only import shared): the
 * runner's claim enumeration needs `TENANT_DIRECTORY`, a provider that
 * exists only in `CatalogModule`'s context (the platform executor is
 * sealed there). The consumer registrations live here too — `hrm` may
 * only import `hrm`+`shared` (the element matrix bars `hrm → api`), so
 * this root module composes `JobConsumersService` over the domain
 * providers HrmModule exports rather than HrmModule reaching up for
 * the runner. Sweeps and the CSV import are consumers of the one
 * `{type → handler}` contract, not bespoke runners.
 */
@Module({
  imports: [SharedModule, CatalogModule, HrmModule],
  providers: [JobRunnerService, JobConsumersService, LeaveSweepsService],
  exports: [JobRunnerService],
})
export class JobsModule {}
