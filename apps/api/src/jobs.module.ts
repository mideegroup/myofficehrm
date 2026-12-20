import { Module } from "@nestjs/common";

import { MembershipReconcileService } from "./catalog/accounts/membership-reconcile.service.js";
import { CatalogModule } from "./catalog/catalog.module.js";
import { JobConsumersService } from "./hrm/jobs/job-consumers.service.js";
import { HrmModule } from "./hrm/hrm.module.js";
import { LeaveSweepsService } from "./hrm/leave/leave-sweeps.service.js";
import { JobRunnerService } from "./shared/jobs/job-runner.service.js";
import { SharedModule } from "./shared/shared.module.js";

/**
 * The job-runner module (P2-T9, adr/0007 cond 11) — composition-root
 * wiring rather than `shared/` (shared may only import shared): the
 * runner's claim enumeration needs `TENANT_DIRECTORY`, whose catalog
 * implementation reaches this root through CatalogModule's global ports
 * module while the platform executor remains sealed inside catalog/.
 * Sparse job contexts use the same directory fallback for adr/0010
 * placement routing. The consumer registrations live here too — `hrm` may
 * only import `hrm`+`shared` (the element matrix bars `hrm → api`), so
 * this root module composes `JobConsumersService` over the domain
 * providers HrmModule exports rather than HrmModule reaching up for
 * the runner. Sweeps and the CSV import are consumers of the one
 * `{type → handler}` contract, not bespoke runners.
 */
@Module({
  imports: [SharedModule, CatalogModule, HrmModule],
  providers: [
    JobRunnerService,
    JobConsumersService,
    LeaveSweepsService,
    // adr/0008 — the membership-index reconcile consumer (catalog/
    // implementation, registered on the runner here: catalog/ cannot
    // import this composition-root module).
    MembershipReconcileService,
  ],
  exports: [JobRunnerService, MembershipReconcileService],
})
export class JobsModule {}
