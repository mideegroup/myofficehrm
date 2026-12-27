import type { RowversionedView } from "@myofficehrm/contracts";

import type { RecordContext } from "./context.js";

/** The stored record as the module reads it — opaque to the platform
 *  except for the token. */
export interface RecordRow {
  readonly rowversion: number;
}

/**
 * Everything the platform needs to know about one record type. Each
 * callback runs inside the platform's transaction.
 */
export interface RecordTypeDefinition<
  Row extends RecordRow,
  View extends RowversionedView,
> {
  /** `<module>.<record>` in kebab-case — unique across the deployment. */
  readonly recordType: string;
  /** The module's error-code family: `<errorPrefix>_CONCURRENT_MODIFICATION`. */
  readonly errorPrefix: string;
  /** Whether a save must carry `expectedRowversion`. Defaults to
   *  `"required"`. */
  readonly expectedRowversion?: "required" | "optional";
  /** Whether users lock a record of this type while editing it. Defaults
   *  to `false`. The module removes the lock when its record goes away —
   *  see `RecordLockRemover`. */
  readonly lockable?: boolean;

  /** Reads the record AND takes its row lock (`SELECT … FOR UPDATE`). The
   *  lock is what makes the version check atomic with the write. */
  findForUpdate(
    context: RecordContext,
    recordId: string,
  ): Promise<Row | undefined>;
  /** The module's 404 for this record. */
  notFound(): Error;
  /** Throws the module's 404 or 403 when the caller may not edit `row`. */
  authorizeEdit(context: RecordContext, row: Row): void | Promise<void>;
  /** Whether the caller passes the record's normal GET authorization. */
  canRead(context: RecordContext, row: Row): boolean | Promise<boolean>;
  /** The record's normal GET projection, including any read audit it
   *  writes. Called for a conflict only after `canRead` allowed it. */
  read(context: RecordContext, row: Row): Promise<View>;
}

/** Modules register each record type once, at startup. */
export interface RecordTypeRegistrar {
  /** Throws when `recordType` is already registered. */
  register<Row extends RecordRow, View extends RowversionedView>(
    definition: RecordTypeDefinition<Row, View>,
  ): void;
}
