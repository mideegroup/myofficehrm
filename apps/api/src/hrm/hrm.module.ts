import { Module } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { MulterModule } from "@nestjs/platform-express";

import type { StorageProvider } from "@myofficehrm/sdk";

import type { Env } from "../shared/config/env.schema.js";
import { storageProviderBinding } from "../shared/documents/storage-provider.js";
import { StorageProviderMulterEngine } from "../shared/documents/upload-storage.engine.js";
import { SharedModule } from "../shared/shared.module.js";
import { CatalogController } from "./catalog/catalog.controller.js";
import { CatalogService } from "./catalog/catalog.service.js";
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
 */
@Module({
  imports: [
    SharedModule,
    MulterModule.registerAsync({
      imports: [SharedModule],
      inject: [storageProviderBinding.provide, ConfigService],
      useFactory: (
        storage: StorageProvider,
        config: ConfigService<Env, true>,
      ) => ({
        storage: new StorageProviderMulterEngine(storage),
        // `fileSize` bounds the file part only — busboy buffers TEXT
        // fields in memory regardless, so unbounded fields are a
        // memory-DoS surface on an authenticated route. The DTO takes
        // ≤4 text fields (documentType/issuingCountry/expiryDate/
        // sensitive) + 1 file part; the limits carry headroom, never
        // unlimited.
        limits: {
          fileSize: config.get("FILE_MAX_BYTES", { infer: true }),
          files: 1,
          fields: 8,
          fieldSize: 8192,
          parts: 12,
        },
      }),
    }),
  ],
  controllers: [
    OrgController,
    EmployeeController,
    DocumentController,
    RowsetController,
    SensitiveController,
    CatalogController,
    ImportController,
  ],
  providers: [
    OrgService,
    EmployeeService,
    DocumentService,
    RowsetService,
    SensitiveService,
    CatalogService,
    ImportService,
  ],
  // The composition root (`jobs.module.ts`) instantiates
  // `JobConsumersService` — the element matrix bars `hrm → api`, so the
  // runner's handler registrations arrive from outside the bucket.
  exports: [EmployeeService, ImportService],
})
export class HrmModule {}
