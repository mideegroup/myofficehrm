import type { RowversionActor } from "./concurrency.js";

/**
 * Record-lock wire contract (`02` §10.1, config-engine §7.5). A lock tells
 * other users that someone is editing a record, so they do not waste
 * effort. It is never the safety check: saves are guarded by
 * `expectedRowversion` whether or not a lock is held.
 */

export interface RecordLock {
  id: string;
  /** The module's registered record type. */
  recordType: string;
  recordId: string;
  holder: RowversionActor;
  lockedAt: string;
}

/** `POST /record-locks`. */
export interface TakeRecordLockBody {
  recordType: string;
  recordId: string;
}

/** `409` — someone else holds the lock. */
export const RECORD_LOCKED_CODE = "RECORD_LOCKED";

/** `error.details` of a {@link RECORD_LOCKED_CODE} answer. */
export interface RecordLockedDetails {
  lock: RecordLock;
}

/** `DELETE /record-locks/:recordType/:recordId` — `released` is `false`
 *  when the caller held no lock, which is not an error. */
export interface ReleaseRecordLockResult {
  released: boolean;
}

/** `GET /record-locks`, oldest first. */
export interface RecordLockPage {
  items: RecordLock[];
  nextCursor: string | null;
}
