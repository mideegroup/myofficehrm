import type { TakeRecordLockBody } from "@myofficehrm/contracts";
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import { RecordLockDialog } from "../components/app/record-lock-dialog";
import { onBeforeSessionExit } from "../lib/session-exit";
import { recordLocksApi } from "../services/record-locks";
import { createEditLock, type EditLockStatus } from "./record-edit-lock";

export interface UseRecordEditLockOptions {
  /** The record to lock, read when an edit starts. */
  lock: () => TakeRecordLockBody;
  /** Loads the latest record once the lock is held; `false` when that
   *  failed, which gives the lock back. */
  reload: () => Promise<boolean>;
  /** The user is leaving mid-edit: drop the edits. The browser may bring
   *  the page back, and it returns read-only. */
  revert?: (() => void) | undefined;
}

export interface UseRecordEditLockResult {
  status: EditLockStatus;
  /** Why the last start failed, when it was not someone else's lock. */
  error: unknown;
  start: () => Promise<void>;
  stop: () => void;
  /** Render once on the page. */
  dialog: ReactNode;
}

/**
 * The record lock's lifecycle on a page (config-engine §7.5): `start` takes
 * it and loads the latest record; `stop`, unmounting, closing the page,
 * signing out and switching organization release it.
 *
 * `useRecordEditor` includes this. Use it directly only for an editor whose
 * draft is not flat form values (the Menu Builder's tree). Options may be
 * fresh closures each render.
 */
export function useRecordEditLock(
  options: UseRecordEditLockOptions,
): UseRecordEditLockResult {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const [editLock] = useState(() => {
    /* Release what was taken, even if the page has moved on since. */
    let held: TakeRecordLockBody | undefined;
    return createEditLock({
      take: async () => {
        const lock = optionsRef.current.lock();
        held = lock;
        return recordLocksApi.take(lock);
      },
      release: async () =>
        held === undefined ? undefined : recordLocksApi.release(held),
      reload: async () => optionsRef.current.reload(),
    });
  });
  const session = useSyncExternalStore(
    editLock.subscribe,
    editLock.getState,
    editLock.getState,
  );

  /* Leaving is an unmount, the browser tearing the page down — which runs
   * no unmount — or an exit from the tenant, whose unmount comes after the
   * credentials the release needs are gone. */
  useEffect(() => {
    const leave = (): Promise<void> => {
      if (editLock.getState().status === "editing")
        optionsRef.current.revert?.();
      return editLock.leave();
    };
    const pageHidden = () => void leave();
    editLock.arrive();
    const offSessionExit = onBeforeSessionExit(leave);
    window.addEventListener("pagehide", pageHidden);
    window.addEventListener("pageshow", editLock.arrive);
    return () => {
      window.removeEventListener("pagehide", pageHidden);
      window.removeEventListener("pageshow", editLock.arrive);
      /* An exit right after still has to wait for this release. */
      void leave().finally(offSessionExit);
    };
  }, [editLock]);

  return {
    status: session.status,
    error: session.error,
    start: editLock.start,
    stop: editLock.stop,
    dialog: (
      <RecordLockDialog
        lock={session.blockedBy}
        onClose={editLock.dismissBlocked}
        onUnlocked={() => void editLock.start()}
      />
    ),
  };
}
