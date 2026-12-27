import {
  RECORD_LOCKED_CODE,
  type RecordLock,
  type RecordLockedDetails,
  type RecordLockPage,
  type ReleaseRecordLockResult,
  type TakeRecordLockBody,
} from "@myofficehrm/contracts";

import { api, ApiError } from "./api";

/** This tab's releases still on their way. The server lets a holder resume
 *  their own lock, so a take that overtook the release of the previous
 *  edit would be answered with a lock that is about to disappear. */
const releasing = new Map<string, Promise<unknown>>();
const keyOf = ({ recordType, recordId }: TakeRecordLockBody) =>
  `${recordType}/${recordId}`;

/** Record locks (`02` §10.1) — generic over every lockable record type. */
export const recordLocksApi = {
  async take(record: TakeRecordLockBody): Promise<RecordLock> {
    await releasing.get(keyOf(record))?.catch(() => undefined);
    return (
      await api<RecordLock>("/record-locks", { method: "POST", body: record })
    ).data;
  },
  /** `keepalive` — the release still goes out while the page is closing. */
  async release(record: TakeRecordLockBody): Promise<void> {
    const key = keyOf(record);
    const request = api<ReleaseRecordLockResult>(
      `/record-locks/${encodeURIComponent(record.recordType)}/${record.recordId}`,
      { method: "DELETE", keepalive: true },
    );
    releasing.set(key, request);
    try {
      await request;
    } finally {
      if (releasing.get(key) === request) releasing.delete(key);
    }
  },
  async list(
    params: { q?: string; cursor?: string } = {},
  ): Promise<RecordLockPage> {
    const search = new URLSearchParams();
    if (params.q !== undefined && params.q !== "") search.set("q", params.q);
    if (params.cursor !== undefined) search.set("cursor", params.cursor);
    const suffix = search.size === 0 ? "" : `?${search.toString()}`;
    return (await api<RecordLockPage>(`/record-locks${suffix}`)).data;
  },
  /** Resolves when the lock is gone, including when it already was. */
  async forceUnlock(lockId: string): Promise<void> {
    try {
      await api<RecordLock>(`/record-locks/${lockId}/force-unlock`, {
        method: "POST",
        body: {},
      });
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 404) throw error;
    }
  },
};

/** The lock a `409 RECORD_LOCKED` names, or `undefined` for any other
 *  failure. */
export function lockedBy(error: unknown): RecordLock | undefined {
  return error instanceof ApiError && error.is(RECORD_LOCKED_CODE)
    ? (error.details as RecordLockedDetails).lock
    : undefined;
}
