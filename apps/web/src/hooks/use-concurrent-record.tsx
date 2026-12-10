import type { RowversionedView } from "@myofficehrm/contracts";
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import { ConflictModal } from "../components/app/conflict-modal";
import {
  createConcurrentRecord,
  isDirty,
  type ConcurrentRecordController,
  type ConcurrentRecordOptions,
  type ConcurrentRecordState,
  type SaveOutcome,
} from "./concurrent-record";

export interface UseConcurrentRecordOptions<
  T extends RowversionedView,
> extends ConcurrentRecordOptions<T> {
  /** Load on mount (default `true`); `false` defers to `reload()`. */
  autoLoad?: boolean | undefined;
  fieldLabel?: ((field: keyof T & string) => string) | undefined;
  formatValue?:
    ((field: keyof T & string, value: unknown) => ReactNode) | undefined;
}

export interface UseConcurrentRecordResult<
  T extends RowversionedView,
> extends ConcurrentRecordState<T> {
  dirty: boolean;
  setDraft: ConcurrentRecordController<T>["setDraft"];
  save: () => Promise<SaveOutcome<T>>;
  reload: () => Promise<void>;
  /** Render once in the form — the host-owned conflict modal. */
  conflictDialog: ReactNode;
}

/**
 * `02` §10.1/§11 — THE never-lose-edits write path for a load/save pair.
 * Holds baseline + draft, sends `expectedRowversion` on save, and on a
 * `409 *_CONCURRENT_MODIFICATION` merges against the payload's
 * `current` and opens the conflict modal (rendered by the host via the
 * returned `conflictDialog`, same shape as `useUnsavedChangesGuard`).
 * Non-conflict failures land on `error` for the surface's usual toast.
 *
 * `load`/`save` may be fresh closures each render — the latest pair is
 * always the one called.
 */
export function useConcurrentRecord<T extends RowversionedView>(
  options: UseConcurrentRecordOptions<T>,
): UseConcurrentRecordResult<T> {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const [controller] = useState(() =>
    createConcurrentRecord<T>({
      load: () => optionsRef.current.load(),
      save: (draft, expectedRowversion) =>
        optionsRef.current.save(draft, expectedRowversion),
    }),
  );
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getState,
    controller.getState,
  );
  const autoLoad = options.autoLoad ?? true;

  useEffect(() => {
    if (autoLoad) void controller.load();
  }, [controller, autoLoad]);

  return {
    ...state,
    dirty: isDirty(state),
    setDraft: controller.setDraft,
    save: controller.save,
    reload: controller.load,
    conflictDialog: (
      <ConflictModal<T>
        open={state.status === "conflict"}
        conflict={state.conflict}
        fieldLabel={options.fieldLabel}
        formatValue={options.formatValue}
        onResolveField={controller.resolveField}
        onTakeTheirs={controller.takeTheirs}
        onKeepMine={() => void controller.keepMine()}
        onDismiss={controller.dismissConflict}
      />
    ),
  };
}
