import { Module } from "@nestjs/common";

import { AccessModule } from "./access/access.module.js";
import { AuthModule } from "./auth/auth.module.js";
import { LookupDataModule } from "./lookup-data/lookup-data.module.js";
import { RecordLocksModule } from "./record-locks/record-locks.module.js";
import { ReportsModule } from "./reports/reports.module.js";
import { WebhooksModule } from "./webhooks/webhooks.module.js";
import { WorkflowsModule } from "./workflows/workflows.module.js";

/**
 * Business-DB platform services bucket (spec 02 §5) — services that
 * operate on tenant-scoped rows through `withTenant()`. P1-T4 lands the
 * first member: the auth surface. P2-T8 adds the access-admin surface
 * (scope groups — `03` §3's `scope_group_id` collections). P3-T4 adds
 * the workflow module home — the `GET /workflow/instances/:id`
 * inspection surface over the shared approval core (leave.md §7/§10.1).
 */
@Module({
  imports: [
    AuthModule,
    AccessModule,
    LookupDataModule,
    WorkflowsModule,
    ReportsModule,
    WebhooksModule,
    RecordLocksModule,
  ],
})
export class PlatformModule {}
