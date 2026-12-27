import { insertRecordLock } from "@myofficehrm/db-business";

import type { TenantExecutor } from "../../db/tenant-executor.js";

/** A lock left behind by a module that is no longer registered — the API
 *  itself can never create one. Test infrastructure only. */
export function seedOrphanLock(
  executor: TenantExecutor,
  tenantId: string,
  record: { recordType: string; recordId: string },
  holderId: string,
): Promise<boolean> {
  return executor.withTenant(tenantId, (tx) =>
    insertRecordLock(tx, tenantId, record, holderId),
  );
}
