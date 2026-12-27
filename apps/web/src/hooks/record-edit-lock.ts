import type { RecordLock } from "@myofficehrm/contracts";

import { lockedBy } from "../services/record-locks";

/**
 * The edit-session half of `useRecordEditor` for a lockable record
 * (config-engine §7.5) — framework-free. Edit takes the lock and reloads
 * the record; save, cancel or leaving releases it. The lock only saves
 * wasted effort: nothing here decides whether a save is safe.
 */

export interface EditLockOptions {
  take: () => Promise<unknown>;
  release: () => Promise<unknown>;
  /** Loads the latest record; `false` when that failed. */
  reload: () => Promise<boolean>;
}

export type EditLockStatus = "viewing" | "starting" | "editing";

export interface EditLockState {
  status: EditLockStatus;
  /** Someone else's lock, found when the user pressed Edit. */
  blockedBy: RecordLock | undefined;
  /** Why the last start failed, when it was not someone else's lock. */
  error: unknown;
}

export interface EditLock {
  getState: () => EditLockState;
  subscribe: (listener: () => void) => () => void;
  start: () => Promise<void>;
  /** Ends the session and releases the lock. Never waits or fails: cancel
   *  must always work, and a lock left behind can be resumed or
   *  force-unlocked. */
  stop: () => void;
  dismissBlocked: () => void;
  /** The page went away (`true`) or came back (`false`). */
  setLeft: (left: boolean) => void;
}

export function createEditLock(options: EditLockOptions): EditLock {
  let state: EditLockState = {
    status: "viewing",
    blockedBy: undefined,
    error: undefined,
  };
  let left = false;
  const listeners = new Set<() => void>();
  const set = (patch: Partial<EditLockState>) => {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };
  const release = () => void options.release().catch(() => undefined);

  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start: async () => {
      if (state.status !== "viewing") return;
      set({ status: "starting", blockedBy: undefined, error: undefined });
      try {
        await options.take();
      } catch (error) {
        const blockedBy = lockedBy(error);
        set({
          status: "viewing",
          blockedBy,
          error: blockedBy === undefined ? error : undefined,
        });
        return;
      }
      const loaded = await options.reload();
      /* The user may have left while the lock was being taken. */
      if (left || !loaded) {
        release();
        set({ status: "viewing" });
        return;
      }
      set({ status: "editing" });
    },
    stop: () => {
      if (state.status !== "editing") return;
      set({ status: "viewing" });
      release();
    },
    dismissBlocked: () => set({ blockedBy: undefined }),
    setLeft: (next) => {
      left = next;
      if (next && state.status === "editing") {
        set({ status: "viewing" });
        release();
      }
    },
  };
}
