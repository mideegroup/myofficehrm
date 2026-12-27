import type { RowversionedView } from "@myofficehrm/contracts";

import type { RecordActor, RecordContext, RecordRequest } from "./context.js";
import type { RecordRow, RecordTypeDefinition } from "./record-type.js";

/** One write to one record. */
export interface GuardedSave<Row extends RecordRow, Prepared, Result> {
  readonly recordId: string;
  /** The `rowversion` the caller's edit started from. */
  readonly expectedRowversion: number | undefined;
  readonly actor: RecordActor;
  readonly request?: RecordRequest;
  /** Replaces the record type's `authorizeEdit` for this operation — an
   *  approve action, or an edit that also needs a field-level permission.
   *  Call `authorizeEdit` from here when both rules apply. */
  authorize?(context: RecordContext, row: Row): void | Promise<void>;
  /** The module's validation, including status rules. Runs only once the
   *  version check has passed; its result reaches `write`. */
  validate(context: RecordContext, row: Row): Prepared | Promise<Prepared>;
  /** Persists the change. Every write must bump the record's
   *  `rowversion`, including one that only touches a child row. */
  write(context: RecordContext, row: Row, prepared: Prepared): Promise<Result>;
}

export interface RecordSaver {
  /**
   * Runs `save` in one transaction: lock and read, authorize, compare the
   * version, validate, write. Anything that fails leaves the record and
   * its related rows unchanged.
   */
  save<Row extends RecordRow, View extends RowversionedView, Prepared, Result>(
    definition: RecordTypeDefinition<Row, View>,
    save: GuardedSave<Row, Prepared, Result>,
  ): Promise<Result>;
}
