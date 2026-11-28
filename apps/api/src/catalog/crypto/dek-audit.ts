import { Inject, Injectable } from "@nestjs/common";

import type { PlatformExecutor } from "@myofficehrm/db-catalog";

import type { AuditEntryInput } from "../../shared/audit/audit-writer.js";
import type { DekAudit } from "../../shared/crypto/dek-audit.js";
import { appendPlatformAuditEntry } from "../audit/platform-audit-entry.js";
import { PLATFORM_EXECUTOR } from "../platform-executor.js";

/**
 * `CatalogDekAudit` — the catalog-side `DEK_AUDIT` binding (P2-T14):
 * mints `tenant.dek.ensure|shred|rewrap` rows on the GLOBAL platform
 * chain through the extracted {@link appendPlatformAuditEntry} core.
 *
 * It exists because `CryptoModule` cannot inject `PlatformAuditWriter`
 * — the writer needs `AuditWriter` (a business-graph dependency from
 * `SharedModule`), and pulling `SharedModule` into the global crypto
 * module would cycle the module graph. The append core itself is the
 * honest seam: identical lock/seq/prevHash/hash protocol, one writer
 * family.
 */
@Injectable()
export class CatalogDekAudit implements DekAudit {
  constructor(
    @Inject(PLATFORM_EXECUTOR) private readonly executor: PlatformExecutor,
  ) {}

  /** Own-tx append — DEK lifecycle ops are system actions, not caller-
   *  tx joins (the audited write already committed elsewhere). */
  record(entry: AuditEntryInput): Promise<void> {
    return this.executor
      .transaction((tx) => appendPlatformAuditEntry(tx, entry))
      .then(() => undefined);
  }
}
