import type { RowversionedView } from "@myofficehrm/contracts";
import { Inject, Injectable } from "@nestjs/common";

import { validationFailed } from "../auth/errors.js";
import { TENANT_EXECUTOR, type TenantExecutor } from "../db/tenant-executor.js";
import { ConcurrentModificationException } from "../errors/concurrent-modification.js";
import { TenantContext } from "../tenancy/tenant-context.js";
import { rethrowCanon } from "./canon-rejection.js";
import type {
  GuardedSave,
  RecordContext,
  RecordRow,
  RecordSaver,
  RecordTypeDefinition,
} from "./contract/index.js";
import { withRecordTransaction } from "./in-repo.js";
import { RecordTypeRegistry } from "./record-type.registry.js";

type Outcome<View, Result> =
  | { conflict: false; result: Result }
  | { conflict: true; current: View | undefined };

/**
 * `02` §10.1's guarded write, once for every module. The order is the
 * contract: lock and read → authorize → compare the version → validate →
 * write, in one transaction.
 *
 * A conflict LEAVES the transaction as a value and is thrown after the
 * commit: reading `current` may have written a sensitive-read audit, and
 * throwing inside would roll that audit back while still handing the
 * caller the data.
 */
@Injectable()
export class RecordSaveService implements RecordSaver {
  constructor(
    @Inject(TENANT_EXECUTOR) private readonly executor: TenantExecutor,
    @Inject(TenantContext) private readonly tenant: TenantContext,
    @Inject(RecordTypeRegistry) private readonly types: RecordTypeRegistry,
  ) {}

  async save<
    Row extends RecordRow,
    View extends RowversionedView,
    Prepared,
    Result,
  >(
    definition: RecordTypeDefinition<Row, View>,
    save: GuardedSave<Row, Prepared, Result>,
  ): Promise<Result> {
    this.types.assertRegistered(definition);
    if (
      save.expectedRowversion === undefined &&
      definition.expectedRowversion !== "optional"
    ) {
      throw validationFailed([
        {
          path: "expectedRowversion",
          message: "expectedRowversion is required",
        },
      ]);
    }

    const outcome = await this.executor
      .withTenant(this.tenant.require().tenantId, (tx) =>
        withRecordTransaction(tx, (transaction) =>
          this.run(definition, save, {
            transaction,
            actor: save.actor,
            request: save.request ?? {},
          }),
        ),
      )
      .catch(rethrowCanon);
    if (outcome.conflict) {
      throw new ConcurrentModificationException(
        definition.errorPrefix,
        outcome.current,
      );
    }
    return outcome.result;
  }

  private async run<
    Row extends RecordRow,
    View extends RowversionedView,
    Prepared,
    Result,
  >(
    definition: RecordTypeDefinition<Row, View>,
    save: GuardedSave<Row, Prepared, Result>,
    context: RecordContext,
  ): Promise<Outcome<View, Result>> {
    const row = await definition.findForUpdate(context, save.recordId);
    if (row === undefined) throw definition.notFound();
    await (save.authorize === undefined
      ? definition.authorizeEdit(context, row)
      : save.authorize(context, row));
    if (
      save.expectedRowversion !== undefined &&
      row.rowversion !== save.expectedRowversion
    ) {
      return {
        conflict: true,
        current: (await definition.canRead(context, row))
          ? await definition.read(context, row)
          : undefined,
      };
    }
    const prepared = await save.validate(context, row);
    return {
      conflict: false,
      result: await save.write(context, row, prepared),
    };
  }
}
