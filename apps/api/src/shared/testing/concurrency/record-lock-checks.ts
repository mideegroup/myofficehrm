import assert from "node:assert/strict";

import type { RecordLock, RecordLockedDetails } from "@myofficehrm/contracts";
import { HttpException } from "@nestjs/common";

import type { RecordTypeCheck } from "./record-type-checks.js";

/**
 * The lock behavior every `lockable` record type must show (`02` §10.1,
 * config-engine §7.5) — run beside `recordTypeChecks`, against a real
 * database. Test infrastructure only.
 */
export type LockUser = "editor" | "otherEditor" | "nonEditor";

export interface RecordLockHarness {
  /** A fresh record both editors may edit; resolves with its id. */
  create(): Promise<string>;
  take(id: string, user: LockUser): Promise<RecordLock>;
  release(id: string, user: LockUser): Promise<boolean>;
  /** The record's lock as stored, whoever holds it. */
  lockOf(id: string): Promise<RecordLock | undefined>;
  /** A valid save, by a user who does not hold the lock, from the current
   *  version. */
  saveAsOtherEditor(id: string): Promise<unknown>;
  /** An administrator's unlock. */
  forceUnlock(lockId: string): Promise<unknown>;
  /** `contendForAuditChain` in the record's tenant. */
  contend(
    steps: readonly (() => Promise<unknown>)[],
  ): Promise<PromiseSettledResult<unknown>[]>;
  /** Every way the module makes a record go away. */
  removals: readonly {
    name: string;
    /** Brings a fresh record into the state `remove` starts from. */
    prepare?: (id: string) => Promise<unknown>;
    remove: (id: string) => Promise<unknown>;
  }[];
}

export function recordLockChecks(
  harness: RecordLockHarness,
): RecordTypeCheck[] {
  const refusal = async (promise: Promise<unknown>): Promise<HttpException> => {
    const error = await promise.then(
      () => undefined,
      (reason: unknown) => reason,
    );
    assert.ok(
      error instanceof HttpException,
      `expected an HTTP rejection, got ${String(error)}`,
    );
    return error;
  };
  /** Asserts `409 RECORD_LOCKED` and returns the lock it names. */
  const locked = async (promise: Promise<unknown>): Promise<RecordLock> => {
    const error = await refusal(promise);
    const body = error.getResponse() as {
      code: string;
      details: RecordLockedDetails;
    };
    assert.equal(error.getStatus(), 409);
    assert.equal(body.code, "RECORD_LOCKED");
    return body.details.lock;
  };

  return [
    {
      name: "a second user is told who holds the lock and since when",
      run: async () => {
        const id = await harness.create();
        const lock = await harness.take(id, "editor");
        assert.deepEqual(await locked(harness.take(id, "otherEditor")), lock);
        assert.notEqual(lock.holder.name, "");
      },
    },
    {
      name: "two users taking the lock together: exactly one gets it",
      run: async () => {
        const id = await harness.create();
        const settled = await Promise.allSettled([
          harness.take(id, "editor"),
          harness.take(id, "otherEditor"),
        ]);
        const won = settled.filter((result) => result.status === "fulfilled");
        const lost = settled.filter((result) => result.status === "rejected");
        assert.equal(won.length, 1);
        assert.deepEqual(
          await locked(Promise.reject(lost[0]!.reason as Error)),
          won[0]!.value,
        );
      },
    },
    {
      name: "the holder resumes their own lock",
      run: async () => {
        const id = await harness.create();
        const lock = await harness.take(id, "editor");
        assert.deepEqual(await harness.take(id, "editor"), lock);
      },
    },
    {
      name: "a user who may not edit the record cannot lock it",
      run: async () => {
        const id = await harness.create();
        const error = await refusal(harness.take(id, "nonEditor"));
        assert.ok([403, 404].includes(error.getStatus()));
        assert.equal(await harness.lockOf(id), undefined);
      },
    },
    {
      name: "only the holder releases a lock; releasing none is not an error",
      run: async () => {
        const id = await harness.create();
        const lock = await harness.take(id, "editor");
        assert.equal(await harness.release(id, "otherEditor"), false);
        assert.deepEqual(await harness.lockOf(id), lock);
        assert.equal(await harness.release(id, "editor"), true);
        assert.equal(await harness.lockOf(id), undefined);
        assert.equal(await harness.release(id, "editor"), false);
        await harness.take(id, "otherEditor");
      },
    },
    {
      name: "a lock never blocks a save",
      run: async () => {
        const id = await harness.create();
        const lock = await harness.take(id, "editor");
        await harness.saveAsOtherEditor(id);
        assert.deepEqual(await harness.lockOf(id), lock);
      },
    },
    ...harness.removals.flatMap(({ name, prepare, remove }) => {
      const lockedRecord = async () => {
        const id = await harness.create();
        await prepare?.(id);
        return { id, lock: await harness.take(id, "editor") };
      };
      return [
        {
          name: `the lock goes with the record: ${name}`,
          run: async () => {
            const { id } = await lockedRecord();
            await remove(id);
            assert.equal(await harness.lockOf(id), undefined);
          },
        },
        ...(["removal", "force-unlock"] as const).map((first) => ({
          name: `a record being ${name} and a force-unlock never deadlock (${first} first)`,
          run: async () => {
            const { id, lock } = await lockedRecord();
            const steps = [
              () => remove(id),
              () => harness.forceUnlock(lock.id),
            ];
            const settled = await harness.contend(
              first === "removal" ? steps : steps.reverse(),
            );
            const [removed, unlocked] =
              first === "removal" ? settled : settled.reverse();
            assert.equal(removed!.status, "fulfilled");
            /* Whoever deletes the lock second finds none: a 404 is fine. */
            if (unlocked!.status === "rejected") {
              const error = await refusal(
                Promise.reject(unlocked!.reason as Error),
              );
              assert.equal(error.getStatus(), 404);
            }
            assert.equal(await harness.lockOf(id), undefined);
          },
        })),
      ];
    }),
  ];
}
