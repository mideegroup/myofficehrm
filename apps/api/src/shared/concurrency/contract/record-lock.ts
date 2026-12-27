import type { RecordTransaction } from "./context.js";

/** What the platform offers a module whose record type is `lockable`. */
export interface RecordLockRemover {
  /**
   * Removes a record's lock, whoever holds it. The module calls this in
   * the transaction that archives, purges or deletes the record — only it
   * knows when that happens. No lock is not an error.
   */
  removeLock(
    transaction: RecordTransaction,
    recordType: string,
    recordId: string,
  ): Promise<void>;
}
