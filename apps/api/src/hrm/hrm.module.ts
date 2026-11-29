import { Module } from "@nestjs/common";

import { documentUploadModule } from "../shared/documents/upload-module.js";
import { SharedModule } from "../shared/shared.module.js";
import { CatalogController } from "./catalog/catalog.controller.js";
import { CatalogService } from "./catalog/catalog.service.js";
import { ConsistencyController } from "./consistency/consistency.controller.js";
import { ConsistencyService } from "./consistency/consistency.service.js";
import { DocumentController } from "./documents/document.controller.js";
import { DocumentService } from "./documents/document.service.js";
import { EmployeeController } from "./employee/employee.controller.js";
import { EmployeeService } from "./employee/employee.service.js";
import { RowsetController } from "./employee/rowset.controller.js";
import { RowsetService } from "./employee/rowset.service.js";
import { SensitiveController } from "./employee/sensitive.controller.js";
import { SensitiveService } from "./employee/sensitive.service.js";
import { ImportController } from "./import/import.controller.js";
import { ImportService } from "./import/import.service.js";
import { LeaveController } from "./leave/leave.controller.js";
import { LeaveService } from "./leave/leave.service.js";
import { NotificationsService } from "./notifications/notifications.service.js";
import { OrgController } from "./org/org.controller.js";
import { OrgService } from "./org/org.service.js";

/**
 * Core HR bucket (spec 02 §5) — P2-T5 landed the org surface (`org/*`);
 * P2-T6 adds the employee surface (`employees`, `employments`,
 * lifecycle events) — the phase's first domain entity. Services carry
 * the §2–§4 invariants; the data path is `EmployeeRepository` +
 * `OrgRepository` in `shared/` (the element matrix bars domain buckets
 * from `@myofficehrm/db-business` — adr/0004's deferred domain-repo
 * seam resolved by the AuthRepository precedent).
 *
 * P2-T7 adds the documents surface (`employees/:id/documents`,
 * `/documents/:id`, the `@Public` `/files/:id/content` fetch) — the
 * upload → AV-scan → signed-serve pipeline (03 §8/§9, 07 §5). Multer
 * is bound module-wide: the `file` part streams straight into the
 * injected StorageProvider under a generated key (never a temp path,
 * never `originalName`), busboy's `fileSize` limit truncates at
 * `FILE_MAX_BYTES` → Nest's 413.
 *
 * P2-T8 adds the §6 row set (`RowsetController`/`RowsetService`):
 * notes (the `notes` field group), contacts, dependants, skills,
 * qualifications, and delegations — coverage lookup, never a grant.
 * The retrofit adds `CatalogController`/`CatalogService` — the
 * tenant-catalog pattern (`/skills`, `/qualification-types`):
 * curatable normalized-unique vocab + is_default suggestion +
 * merged_*_id redirect + §10 lifecycle, which the §6 rows' writes
 * resolve through.
 *
 * P3-T2 adds the leave admin surface (`/leave/types`,
 * `/leave/policies`) — the module's first runtime surface on the
 * P3-T1 schema: §10 lifecycle on the reference entity + §3.1's
 * effective-dated succession under a per-type advisory lock.
 */
@Module({
  imports: [SharedModule, documentUploadModule()],
  controllers: [
    OrgController,
    EmployeeController,
    DocumentController,
    RowsetController,
    SensitiveController,
    CatalogController,
    ImportController,
    LeaveController,
    ConsistencyController,
  ],
  providers: [
    OrgService,
    EmployeeService,
    DocumentService,
    RowsetService,
    SensitiveService,
    CatalogService,
    ImportService,
    LeaveService,
    ConsistencyService,
    // P3-T8 — the §12.2 derivation consumers register on the outbox
    // at module init (the service must instantiate wherever HrmModule
    // loads: app, jobs, specs) + the `13` §1 own-read surface the
    // BFF delegates to.
    NotificationsService,
  ],
  // The composition root (`jobs.module.ts`) instantiates
  // `JobConsumersService` — the element matrix bars `hrm → api`, so the
  // runner's handler registrations arrive from outside the bucket.
  // DocumentService/RowsetService/SensitiveService export for
  // `bff/`'s ESS delegation (P2-T11 — the thin layer calls domain
  // services, it never re-implements their reads).
  exports: [
    EmployeeService,
    ImportService,
    DocumentService,
    RowsetService,
    SensitiveService,
    // P3-T6 — LeaveSweepsService (the leave.* job consumers) is a
    // JobsModule provider — it injects the runner, which the element
    // matrix keeps out of this bucket — so its LeaveService dependency
    // crosses the module boundary here instead.
    LeaveService,
    // Same seam for `JobConsumersService.consistencyCheck` — the
    // domain-assertion half of the P2-T9 consumer.
    ConsistencyService,
    // P3-T8 — the `bff/` notifications surface delegates here (the
    // thin layer never re-implements the own-bind + read-state rules).
    NotificationsService,
  ],
})
export class HrmModule {}
