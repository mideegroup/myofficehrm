import type {
  RowversionedView,
  TakeRecordLockBody,
} from "@myofficehrm/contracts";
import {
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import {
  ConflictModal,
  formatRecordValue,
} from "../components/app/conflict-modal";
import { RecordLockDialog } from "../components/app/record-lock-dialog";
import { StaleActionDialog } from "../components/app/stale-action-dialog";
import { onBeforeSessionExit } from "../lib/session-exit";
import { recordLocksApi } from "../services/record-locks";
import {
  isDirty,
  type ActionOutcome,
  type ConcurrentRecordStatus,
  type SaveOutcome,
} from "./concurrent-record";
import { createEditLock } from "./record-edit-lock";
import {
  changedFields,
  changesOf,
  createRecordEditor,
  formField,
  valuesOf,
  type EditorRecord,
  type RecordEditorOptions,
} from "./record-editor";

export interface UseRecordEditorOptions<
  Dto extends RowversionedView,
  Values extends object,
> extends RecordEditorOptions<Dto, Values> {
  /** After every successful save, including one made from the conflict
   *  dialog. */
  onSaved?: ((record: Dto) => void) | undefined;
  fieldLabel?: ((field: keyof Values & string) => string) | undefined;
  /** Defaults to `formatRecordValue` (money, dates, plain text). */
  formatValue?:
    ((field: keyof Values & string, value: unknown) => ReactNode) | undefined;
  /** Lock the record while it is edited. The record type must be registered
   *  as lockable. Without it the record is always editable. */
  lock?: TakeRecordLockBody | undefined;
}

export interface UseRecordEditorResult<
  Dto extends RowversionedView,
  Values extends object,
> {
  status: ConcurrentRecordStatus;
  /** The last load/save/action failure that was not a conflict. */
  error: unknown;
  /** The newest server record — a 409's `current` after a conflict. */
  record: Dto | undefined;
  /** `record`'s values: what the draft is compared with. */
  savedValues: Values | undefined;
  values: Values | undefined;
  /** The draft's differences from `savedValues`. */
  changed: Partial<Values>;
  dirty: boolean;
  /** Key for a form that owns its draft — see `RecordEditor`. */
  revision: number;
  setValues: (changes: Partial<Values>) => void;
  save: (changes?: Partial<Values>) => Promise<SaveOutcome<EditorRecord<Dto>>>;
  revert: () => void;
  reload: () => Promise<void>;
  /** Whether the form may be edited — always, unless `lock` is set. */
  editing: boolean;
  /** The lock is being taken and the record reloaded. */
  startingEdit: boolean;
  /** The Edit button: takes the lock and loads the latest record, or opens
   *  the dialog naming who holds it. */
  startEditing: () => Promise<void>;
  /** The Cancel button: drops the edits and releases the lock. */
  cancelEditing: () => void;
  /** Runs an action that must not merge or retry (approve, lock). */
  runAction: (
    perform: (expectedRowversion: number) => Promise<Dto>,
  ) => Promise<ActionOutcome<EditorRecord<Dto>>>;
  /** Render once on the page. */
  dialogs: ReactNode;
}

/**
 * `02` §10.1 — load, edit and save ONE record, with both conflict dialogs.
 * The module supplies the calls, the projection onto form values, labels
 * and linked fields; everything about conflicts is the platform's. With
 * `lock` set, the record is read-only until `startEditing`, and a save,
 * `cancelEditing` or leaving the page releases the lock.
 *
 * Options may be fresh closures each render — the latest are always used.
 * One hook instance serves one record: key the component by record id.
 */
export function useRecordEditor<
  Dto extends RowversionedView,
  Values extends object,
>(
  options: UseRecordEditorOptions<Dto, Values>,
): UseRecordEditorResult<Dto, Values> {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const [editor] = useState(() =>
    createRecordEditor<Dto, Values>({
      load: () => optionsRef.current.load(),
      toValues: (record) => optionsRef.current.toValues(record),
      save: (input) => optionsRef.current.save(input),
      linkedFields: options.linkedFields,
    }),
  );
  const { controller } = editor;
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getState,
    controller.getState,
  );

  const [editLock] = useState(() => {
    const lock = (): TakeRecordLockBody => {
      if (optionsRef.current.lock === undefined)
        throw new Error("useRecordEditor: startEditing() needs `lock`");
      return optionsRef.current.lock;
    };
    return createEditLock({
      take: async () => recordLocksApi.take(lock()),
      release: async () => recordLocksApi.release(lock()),
      reload: async () => {
        await controller.load();
        return controller.getState().error === undefined;
      },
    });
  });
  const session = useSyncExternalStore(
    editLock.subscribe,
    editLock.getState,
    editLock.getState,
  );

  useEffect(() => {
    void controller.load();
  }, [controller]);

  /* Leaving is an unmount, the browser tearing the page down — which runs
   * no unmount — or an exit from the tenant, whose unmount comes after the
   * credentials the release needs are gone. */
  useEffect(() => {
    const leave = (): Promise<void> => {
      /* The browser may bring this page back: it returns read-only, so it
       * must not show edits that nobody can save any more. */
      if (editLock.getState().status === "editing") editor.revert();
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
  }, [editLock, editor]);

  const notifySaved = async (
    saving: Promise<SaveOutcome<EditorRecord<Dto>>>,
  ) => {
    const outcome = await saving;
    if (outcome.status === "saved") {
      editLock.stop();
      optionsRef.current.onSaved?.(outcome.record.source);
    }
    return outcome;
  };

  const { baseline, draft, staleAction } = state;
  const fieldLabel = (field: string) =>
    options.fieldLabel?.(formField(field) as keyof Values & string) ??
    formField(field);
  const formatValue = (field: string, value: unknown) =>
    options.formatValue === undefined
      ? formatRecordValue(value)
      : options.formatValue(formField(field) as keyof Values & string, value);

  return {
    status: state.status,
    error: session.error ?? state.error,
    record: baseline?.source,
    savedValues: baseline === undefined ? undefined : valuesOf(baseline),
    values: draft === undefined ? undefined : valuesOf(draft),
    changed:
      baseline === undefined || draft === undefined
        ? {}
        : changesOf(baseline, draft),
    dirty: isDirty(state),
    revision: editor.getRevision(),
    setValues: editor.setValues,
    save: (changes) => notifySaved(editor.save(changes)),
    revert: editor.revert,
    reload: controller.load,
    editing: options.lock === undefined || session.status === "editing",
    startingEdit: session.status === "starting",
    startEditing: editLock.start,
    cancelEditing: () => {
      editor.revert();
      editLock.stop();
    },
    runAction: editor.act,
    dialogs: (
      <>
        <ConflictModal<EditorRecord<Dto>>
          open={state.status === "conflict"}
          conflict={state.conflict}
          fieldLabel={fieldLabel}
          formatValue={formatValue}
          onResolveField={controller.resolveField}
          onTakeTheirs={controller.takeTheirs}
          onKeepMine={() => void notifySaved(controller.keepMine())}
          onDismiss={controller.dismissConflict}
        />
        <StaleActionDialog<EditorRecord<Dto>>
          stale={staleAction}
          changedFields={
            staleAction === undefined
              ? []
              : changedFields(staleAction.previous, staleAction.current)
          }
          fieldLabel={fieldLabel}
          formatValue={formatValue}
          onReview={controller.dismissStaleAction}
        />
        <RecordLockDialog
          lock={session.blockedBy}
          onClose={editLock.dismissBlocked}
          onUnlocked={() => void editLock.start()}
        />
      </>
    ),
  };
}
