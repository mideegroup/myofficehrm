import type { DynamicModule } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { MulterModule } from "@nestjs/platform-express";

import type { StorageProvider } from "@myofficehrm/sdk";

import type { Env } from "../config/env.schema.js";
import { SharedModule } from "../shared.module.js";
import { storageProviderBinding } from "./storage-provider.js";
import { StorageProviderMulterEngine } from "./upload-storage.engine.js";

/**
 * The upload pipeline's multer binding (P2-T11 extraction — the
 * documents surface's registration, now shared by every bucket that
 * accepts multipart bytes: HRM's `POST /employees/:id/documents` and
 * the ESS `POST /bff/v1/documents`). Bytes stream straight into the
 * injected `StorageProvider` under a generated `storageKey` — never a
 * temp path, never `originalName`; busboy's limits bound the whole
 * request (an unbounded text field is a memory-DoS surface on an
 * authenticated route, so they carry headroom, never unlimited).
 *
 * Identical options on every registration — MulterModule scopes its
 * options provider per importer, so two registrations of the same
 * factory stay consistent by construction.
 */
export function documentUploadModule(): DynamicModule {
  return MulterModule.registerAsync({
    imports: [SharedModule],
    inject: [storageProviderBinding.provide, ConfigService],
    useFactory: (
      storage: StorageProvider,
      config: ConfigService<Env, true>,
    ) => ({
      storage: new StorageProviderMulterEngine(storage),
      // `fileSize` bounds the file part only — busboy buffers TEXT
      // fields in memory regardless. The upload DTOs take ≤4 text
      // fields (documentType/issuingCountry/expiryDate/sensitive) + 1
      // file part.
      limits: {
        fileSize: config.get("FILE_MAX_BYTES", { infer: true }),
        files: 1,
        fields: 8,
        fieldSize: 8192,
        parts: 12,
      },
    }),
  });
}
