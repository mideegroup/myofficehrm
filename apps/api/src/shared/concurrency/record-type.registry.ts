import type { RowversionedView } from "@myofficehrm/contracts";
import { Injectable } from "@nestjs/common";

import type {
  RecordRow,
  RecordTypeDefinition,
  RecordTypeRegistrar,
} from "./contract/index.js";

const RECORD_TYPE = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/;
const ERROR_PREFIX = /^[A-Z][A-Z0-9_]*$/;

/**
 * The deployment's record types (`02` §10.1). Modules register from their
 * own `onModuleInit`, the way job handlers do; it lives in `shared/`
 * because domain buckets cannot import each other.
 */
@Injectable()
export class RecordTypeRegistry implements RecordTypeRegistrar {
  private readonly definitions = new Map<string, unknown>();

  register<Row extends RecordRow, View extends RowversionedView>(
    definition: RecordTypeDefinition<Row, View>,
  ): void {
    const { recordType, errorPrefix } = definition;
    if (!RECORD_TYPE.test(recordType)) {
      throw new Error(`record type '${recordType}' is not <module>.<record>`);
    }
    if (!ERROR_PREFIX.test(errorPrefix)) {
      throw new Error(
        `record type '${recordType}' has an invalid error prefix '${errorPrefix}'`,
      );
    }
    if (this.definitions.has(recordType)) {
      throw new Error(`record type '${recordType}' registered twice`);
    }
    this.definitions.set(recordType, definition);
  }

  find(
    recordType: string,
  ): RecordTypeDefinition<RecordRow, RowversionedView> | undefined {
    /* The rows a definition hands out are only ever given back to it. */
    return this.definitions.get(recordType) as
      RecordTypeDefinition<RecordRow, RowversionedView> | undefined;
  }

  /** Refuses a definition that never went through {@link register}. */
  assertRegistered<Row extends RecordRow, View extends RowversionedView>(
    definition: RecordTypeDefinition<Row, View>,
  ): void {
    if (this.definitions.get(definition.recordType) !== definition) {
      throw new Error(
        `record type '${definition.recordType}' is not registered`,
      );
    }
  }
}
