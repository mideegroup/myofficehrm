import assert from "node:assert/strict";

import type { RowversionedView } from "@myofficehrm/contracts";
import { HttpException } from "@nestjs/common";

import { ConcurrentModificationException } from "../../errors/concurrent-modification.js";

/**
 * The `02` §10.1 behavior every registered record type must show, as
 * checks a module runs against its own record type and a real database:
 *
 * ```ts
 * for (const check of recordTypeChecks(harness)) it(check.name, check.run);
 * ```
 *
 * Test infrastructure only — no product code imports this file.
 */
export interface RecordTypeHarness {
  errorPrefix: string;
  /** A fresh record that accepts {@link save}; resolves with its id. */
  create(): Promise<string>;
  /** The record's normal GET, as a user who may read and edit it. */
  read(id: string): Promise<RowversionedView>;
  /** A valid edit by that user. Every call must write a new value. */
  save(id: string, expectedRowversion: number | undefined): Promise<unknown>;
  /** The same edit by a user who may edit but not read the record. */
  saveWithoutReadAccess(
    id: string,
    expectedRowversion: number,
  ): Promise<unknown>;
  /** The same edit by a user who may not edit the record. */
  saveWithoutWriteAccess(
    id: string,
    expectedRowversion: number,
  ): Promise<unknown>;
  /** Moves the record to a state in which {@link save} is refused. */
  makeUneditable(id: string): Promise<unknown>;
  /** Everything a save may touch, as stored — the record and its related
   *  rows. */
  stored(id: string): Promise<unknown>;
  /** An edit that writes ONLY a child row, for records that have them. */
  saveChild?(id: string, expectedRowversion: number): Promise<unknown>;
  /** How many audit rows the record's sensitive reads have written. */
  sensitiveReadAudits?(id: string): Promise<number>;
}

export interface RecordTypeCheck {
  name: string;
  run: () => Promise<void>;
}

async function rejection(promise: Promise<unknown>): Promise<HttpException> {
  const error = await promise.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  assert.ok(
    error instanceof HttpException,
    `expected an HTTP rejection, got ${String(error)}`,
  );
  return error;
}

export function recordTypeChecks(
  harness: RecordTypeHarness,
): RecordTypeCheck[] {
  const { saveChild, sensitiveReadAudits } = harness;

  async function conflict(
    promise: Promise<unknown>,
  ): Promise<ConcurrentModificationException<RowversionedView>> {
    const error = await rejection(promise);
    assert.ok(
      error instanceof ConcurrentModificationException,
      `expected a conflict, got ${JSON.stringify(error.getResponse())}`,
    );
    assert.equal(error.getStatus(), 409);
    assert.equal(error.code, `${harness.errorPrefix}_CONCURRENT_MODIFICATION`);
    return error as ConcurrentModificationException<RowversionedView>;
  }

  /** A record someone else saved after `loaded` was read. */
  async function changedSinceLoad() {
    const id = await harness.create();
    const loaded = await harness.read(id);
    await harness.save(id, loaded.rowversion);
    return { id, stale: loaded.rowversion };
  }

  const checks: RecordTypeCheck[] = [
    {
      name: "a save with the loaded version lands and moves the version",
      run: async () => {
        const id = await harness.create();
        const { rowversion } = await harness.read(id);
        await harness.save(id, rowversion);
        assert.ok((await harness.read(id)).rowversion > rowversion);
      },
    },
    {
      name: "a stale save writes nothing and returns the current record",
      run: async () => {
        const { id, stale } = await changedSinceLoad();
        const before = await harness.stored(id);
        const { current } = await conflict(harness.save(id, stale));
        assert.deepEqual(current, await harness.read(id));
        assert.deepEqual(await harness.stored(id), before);
      },
    },
    {
      name: "a save without expectedRowversion is a validation error and writes nothing",
      run: async () => {
        const id = await harness.create();
        const before = await harness.stored(id);
        const error = await rejection(harness.save(id, undefined));
        assert.equal(error.getStatus(), 422);
        const { details } = error.getResponse() as {
          details: { path: string }[];
        };
        assert.deepEqual(
          details.map(({ path }) => path),
          ["expectedRowversion"],
        );
        assert.deepEqual(await harness.stored(id), before);
      },
    },
    {
      name: "a stale save on a record that is no longer editable returns the conflict, not the state error",
      run: async () => {
        const id = await harness.create();
        const { rowversion } = await harness.read(id);
        await harness.makeUneditable(id);
        await conflict(harness.save(id, rowversion));
        /* The fresh version reaches the state rule — `current` never makes
         * an ineligible edit writable. */
        const fresh = await harness.read(id);
        const error = await rejection(harness.save(id, fresh.rowversion));
        assert.ok(!(error instanceof ConcurrentModificationException));
      },
    },
    {
      name: "a stale save by a user who cannot read the record carries no current",
      run: async () => {
        const { id, stale } = await changedSinceLoad();
        const { current } = await conflict(
          harness.saveWithoutReadAccess(id, stale),
        );
        assert.equal(current, undefined);
      },
    },
    {
      name: "a user who may not edit the record is refused before the version is compared",
      run: async () => {
        const { id, stale } = await changedSinceLoad();
        const error = await rejection(
          harness.saveWithoutWriteAccess(id, stale),
        );
        assert.ok([403, 404].includes(error.getStatus()));
      },
    },
    {
      name: "a missing record is the module's 404",
      run: async () => {
        const error = await rejection(
          harness.save("00000000-0000-4000-8000-00000000dead", 1),
        );
        assert.equal(error.getStatus(), 404);
      },
    },
    {
      name: "of two simultaneous saves from the same version exactly one lands",
      run: async () => {
        const id = await harness.create();
        const { rowversion } = await harness.read(id);
        const settled = await Promise.allSettled([
          harness.save(id, rowversion),
          harness.save(id, rowversion),
        ]);
        const lost = settled.filter((result) => result.status === "rejected");
        assert.equal(lost.length, 1);
        await conflict(Promise.reject(lost[0]!.reason as Error));
      },
    },
  ];

  if (saveChild !== undefined) {
    checks.push({
      name: "a child-row write moves the record's version and is itself guarded",
      run: async () => {
        const id = await harness.create();
        const { rowversion } = await harness.read(id);
        await saveChild(id, rowversion);
        const before = await harness.stored(id);
        await conflict(harness.save(id, rowversion));
        await conflict(saveChild(id, rowversion));
        assert.deepEqual(await harness.stored(id), before);
      },
    });
  }
  if (sensitiveReadAudits !== undefined) {
    checks.push({
      name: "the sensitive-read audit for current survives the 409",
      run: async () => {
        const { id, stale } = await changedSinceLoad();
        const before = await sensitiveReadAudits(id);
        await conflict(harness.save(id, stale));
        assert.ok((await sensitiveReadAudits(id)) > before);
      },
    });
  }
  return checks;
}
