/** Framework-free interaction machine behind `RecordSheet`. The controlled
 *  baseline/draft remain consumer-owned; this module owns only the edit,
 *  dirty-guard and save-settlement transitions so those transitions can be
 *  tested without a DOM. */

export type RecordSheetValues = Record<string, string>;

export interface RecordSheetSaveError {
  title: string;
  description?: string | undefined;
  items?: readonly string[] | undefined;
}

/** Terminal outcome of an actual persistence attempt. `saved` carries the
 *  server-acknowledged authoritative projection; it is never the shape for a
 *  local conflict resolution such as take-theirs, which does not save and
 *  therefore must not produce the saved effect. */
export type RecordSheetSaveResult =
  | { status: "saved"; baseline: RecordSheetValues }
  | { status: "conflict" }
  | { status: "error"; error: RecordSheetSaveError };

function isRecordSheetSaveError(value: unknown): value is RecordSheetSaveError {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as {
    title?: unknown;
    description?: unknown;
    items?: unknown;
  };
  if (typeof candidate.title !== "string") return false;
  if (
    candidate.description !== undefined &&
    typeof candidate.description !== "string"
  ) {
    return false;
  }
  if (
    candidate.items !== undefined &&
    (!Array.isArray(candidate.items) ||
      candidate.items.some((item) => typeof item !== "string"))
  ) {
    return false;
  }
  return true;
}

/* The result type is static consumer contract, but an external adapter can
 * violate it at runtime. Validate only the envelope shape here; malformed
 * input is settled through the caller-owned fallback without reading or
 * presenting any raw payload. A saved baseline is validated exactly against
 * the tracked projection later, once editable keys are available. */
function isRecordSheetSaveResultEnvelope(
  value: unknown,
): value is RecordSheetSaveResult {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as {
    status?: unknown;
    baseline?: unknown;
    error?: unknown;
  };
  if (candidate.status === "saved") {
    return (
      typeof candidate.baseline === "object" && candidate.baseline !== null
    );
  }
  if (candidate.status === "conflict") return true;
  if (candidate.status === "error") {
    return isRecordSheetSaveError(candidate.error);
  }
  return false;
}

export const recordSheetSaveAttemptBrand: unique symbol = Symbol(
  "RecordSheetSaveAttempt",
);

/** Opaque correlation token for one accepted external save attempt. The
 *  object identity is significant; consumers must store and return it, never
 *  inspect, copy, serialize or fabricate it. */
export interface RecordSheetSaveAttempt {
  readonly [recordSheetSaveAttemptBrand]: true;
}

export interface RecordSheetMachineState {
  editing: boolean;
  dirty: boolean;
  savePending: boolean;
  saveError: RecordSheetSaveError | undefined;
  leavePending: boolean;
}

export interface RecordSheetMachineOptions {
  getEditableKeys: () => readonly string[];
  getBaseline: () => RecordSheetValues;
  getDraft: () => RecordSheetValues;
  /** Called when the sheet itself must adopt a server-acknowledged baseline.
   *  Concurrent-record owners may omit it when their save controller already
   *  rebases the controlled record before settlement. */
  onBaselineChange?: ((next: RecordSheetValues) => void) | undefined;
  onDraftChange: (next: RecordSheetValues) => void;
  /** Whether a saved settlement writes its authoritative projection through
   *  the controlled callbacks. Defaults to true. Concurrent-record owners
   *  return false because their controller has already rebased baseline and
   *  draft; edit input/cancel still use `onDraftChange` normally. */
  getAdoptSavedBaseline?: (() => boolean) | undefined;
  onSave: (draft: RecordSheetValues) => Promise<RecordSheetSaveResult>;
  getUnexpectedSaveError: () => RecordSheetSaveError;
  /** Terminal saved-effect hook — the component owns toast presentation. */
  onSaved?: ((baseline: RecordSheetValues) => void) | undefined;
}

export interface RecordSheetLeaveOptions {
  /** Used by tab switching: a clean guard passage leaves edit mode as part
   *  of the deferred lane. Dirty passages already exit through Discard. */
  exitEdit?: boolean | undefined;
}

export interface RecordSheetMachine {
  getState: () => RecordSheetMachineState;
  subscribe: (listener: () => void) => () => void;
  startEdit: () => void;
  changeField: (key: string, value: string) => void;
  cancelEdit: () => void;
  /** Leave edit mode without touching the controlled draft. Callers use
   *  this only after a clean guard passage, where draft already equals the
   *  current baseline. */
  exitEdit: () => void;
  requestLeave: (
    leave: () => void,
    options?: RecordSheetLeaveOptions,
  ) => boolean;
  discardPendingLeave: () => void;
  keepEditing: () => void;
  save: () => Promise<void>;
  /** Begin an externally driven conflict-resolution retry. The sheet freezes
   *  exactly the same lanes as the built-in Save lane until the matching
   *  `completeSave` call. Returns the opaque token identifying this attempt,
   *  or undefined when no attempt was accepted. This is a persistence-attempt
   *  lane only: local conflict resolutions that do not retry a save must not
   *  use it. */
  beginSave: () => RecordSheetSaveAttempt | undefined;
  /** Complete the externally driven retry identified by `attempt`.
   *  Completions without the exact active attempt token — including late
   *  completions after close/reset/dispose — are ignored. */
  completeSave: (
    result: RecordSheetSaveResult,
    attempt: RecordSheetSaveAttempt,
  ) => void;
  /** Local-state reset for a close or a different record key. In-flight
   *  completions become stale and are ignored. */
  reset: () => void;
  /** Temporarily deactivate while a React effect owner is unmounted. Unlike
   *  `dispose`, this is reversible so a StrictMode effect remount can use the
   *  same machine without making its lanes permanently inert. */
  deactivate: () => void;
  /** Reactivate after a temporary effect-owner unmount. */
  activate: () => void;
  /** Terminal owner teardown; unlike deactivate, this cannot be reversed. */
  dispose: () => void;
}

/** Validate the controlled-projection contract exactly: baseline and draft
 *  cover the tracked editable keys, share one key set, and carry no extras.
 *  Fixed facts intentionally never appear in either map. */
export function assertRecordSheetProjections(
  baseline: RecordSheetValues,
  draft: RecordSheetValues,
  editableKeys: readonly string[],
): void {
  const expected = new Set(editableKeys);
  if (expected.size !== editableKeys.length) {
    throw new Error("RecordSheet editable keys must be unique");
  }
  const baselineKeys = new Set(Object.keys(baseline));
  const draftKeys = new Set(Object.keys(draft));
  if (baselineKeys.size !== expected.size || draftKeys.size !== expected.size) {
    throw new Error(
      "RecordSheet baseline and draft must be complete projections of the editable keys",
    );
  }
  for (const key of expected) {
    if (!baselineKeys.has(key) || !draftKeys.has(key)) {
      throw new Error(
        `RecordSheet controlled values are missing editable key "${key}"`,
      );
    }
  }
}

export function recordSheetDirty(
  editing: boolean,
  baseline: RecordSheetValues,
  draft: RecordSheetValues,
  editableKeys: readonly string[],
): boolean {
  assertRecordSheetProjections(baseline, draft, editableKeys);
  if (!editing) return false;
  return editableKeys.some((key) => baseline[key] !== draft[key]);
}

export function createRecordSheetMachine(
  options: RecordSheetMachineOptions,
): RecordSheetMachine {
  let editing = false;
  let savePending = false;
  let externalSaveAttempt: RecordSheetSaveAttempt | undefined;
  let saveError: RecordSheetSaveError | undefined;
  let pendingLeave: (() => void) | undefined;
  let saveEpoch = 0;
  let active = true;
  let disposed = false;
  const listeners = new Set<() => void>();
  const inert = () => disposed || !active;

  const notify = () => {
    for (const listener of listeners) listener();
  };

  const controlled = () => {
    const baseline = options.getBaseline();
    const draft = options.getDraft();
    const editableKeys = options.getEditableKeys();
    assertRecordSheetProjections(baseline, draft, editableKeys);
    return { baseline, draft, editableKeys };
  };

  const dirty = () => {
    const { baseline, draft, editableKeys } = controlled();
    return recordSheetDirty(editing, baseline, draft, editableKeys);
  };

  const applySaveResult = (result: RecordSheetSaveResult) => {
    if (!isRecordSheetSaveResultEnvelope(result)) {
      /* A malformed settlement is terminal for the attempt but must never
       * strand the sheet in its frozen pending representation. The raw value
       * is deliberately discarded; only the caller-supplied localized fallback
       * reaches controlled state. */
      editing = true;
      savePending = false;
      saveError = options.getUnexpectedSaveError();
      notify();
      return;
    }
    if (result.status === "saved") {
      const { editableKeys } = controlled();
      let validAuthoritativeBaseline = true;
      try {
        assertRecordSheetProjections(
          result.baseline,
          result.baseline,
          editableKeys,
        );
      } catch {
        validAuthoritativeBaseline = false;
      }
      if (!validAuthoritativeBaseline) {
        /* A malformed authoritative projection is a settlement-contract
         * violation, but adopting even part of it would corrupt controlled
         * record state. Reject the whole result into the same caller-owned,
         * localized fallback lane as a broken save transport. */
        editing = true;
        savePending = false;
        saveError = options.getUnexpectedSaveError();
        notify();
        return;
      }
      if (options.getAdoptSavedBaseline?.() !== false) {
        options.onBaselineChange?.(result.baseline);
        options.onDraftChange(result.baseline);
      }
      editing = false;
      savePending = false;
      saveError = undefined;
      pendingLeave = undefined;
      notify();
      options.onSaved?.(result.baseline);
      return;
    }
    if (result.status === "conflict") {
      editing = true;
      savePending = false;
      saveError = undefined;
      notify();
      return;
    }
    editing = true;
    savePending = false;
    saveError = result.error;
    notify();
  };

  return {
    getState: () => ({
      editing,
      dirty: dirty(),
      savePending,
      saveError,
      leavePending: pendingLeave !== undefined,
    }),
    subscribe: (listener) => {
      if (disposed) return () => undefined;
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    startEdit: () => {
      if (inert() || savePending || editing) return;
      const { baseline } = controlled();
      options.onDraftChange({ ...baseline });
      editing = true;
      saveError = undefined;
      notify();
    },
    changeField: (key, value) => {
      if (inert() || savePending || !editing) return;
      const { draft, editableKeys } = controlled();
      if (!editableKeys.includes(key)) return;
      options.onDraftChange({ ...draft, [key]: value });
    },
    cancelEdit: () => {
      if (inert() || savePending || !editing) return;
      const { baseline } = controlled();
      options.onDraftChange({ ...baseline });
      editing = false;
      saveError = undefined;
      notify();
    },
    exitEdit: () => {
      if (inert() || savePending) return;
      editing = false;
      saveError = undefined;
      notify();
    },
    requestLeave: (leave, leaveOptions = {}) => {
      if (inert() || savePending) return false;
      if (!dirty()) {
        if (leaveOptions.exitEdit === true && editing) {
          editing = false;
          saveError = undefined;
          notify();
        }
        leave();
        return true;
      }
      if (pendingLeave !== undefined) return false;
      pendingLeave = leave;
      notify();
      return false;
    },
    discardPendingLeave: () => {
      if (inert() || savePending || pendingLeave === undefined) return;
      const leave = pendingLeave;
      pendingLeave = undefined;
      const { baseline } = controlled();
      options.onDraftChange({ ...baseline });
      editing = false;
      saveError = undefined;
      notify();
      leave();
    },
    keepEditing: () => {
      if (inert() || pendingLeave === undefined) return;
      pendingLeave = undefined;
      notify();
    },
    save: async () => {
      if (inert() || savePending || !editing) return;
      const { draft } = controlled();
      const draftSnapshot = { ...draft };
      const attempt = ++saveEpoch;
      savePending = true;
      saveError = undefined;
      notify();
      try {
        const result = await options.onSave(draftSnapshot);
        if (!disposed && active && attempt === saveEpoch) {
          applySaveResult(result);
        }
      } catch {
        /* The contract requires tri-state resolution. A rejection is already
         * outside that contract, so the thrown value is deliberately never
         * read, decoded or interpolated — only the caller-supplied localized
         * fallback reaches the sheet. */
        if (!disposed && active && attempt === saveEpoch) {
          applySaveResult({
            status: "error",
            error: options.getUnexpectedSaveError(),
          });
        }
      }
    },
    beginSave: () => {
      if (inert() || savePending || !editing) return undefined;
      /* The external retry owns the same pending representation as the
       * built-in lane, so every close/tab/cancel/save/input freeze keyed
       * off savePending applies without a parallel state shape. The token is
       * a fresh object per accepted attempt, so identity comparison cannot be
       * satisfied by a stale or foreign completion. */
      const attempt: RecordSheetSaveAttempt = {
        [recordSheetSaveAttemptBrand]: true,
      };
      saveEpoch += 1;
      savePending = true;
      externalSaveAttempt = attempt;
      saveError = undefined;
      notify();
      return attempt;
    },
    completeSave: (result, attempt) => {
      if (inert() || externalSaveAttempt !== attempt) return;
      /* Only the exact token issued by the active begin may settle here.
       * reset/dispose clear the active token, so when a later begin mints a
       * fresh token an older terminal result still does not match; it stays
       * stale instead of mutating or toasting behind the attempt now
       * occupying the lane. */
      externalSaveAttempt = undefined;
      saveEpoch += 1;
      applySaveResult(result);
    },
    reset: () => {
      if (inert()) return;
      saveEpoch += 1;
      editing = false;
      savePending = false;
      externalSaveAttempt = undefined;
      saveError = undefined;
      pendingLeave = undefined;
      notify();
    },
    deactivate: () => {
      if (disposed) return;
      active = false;
    },
    activate: () => {
      if (disposed) return;
      active = true;
    },
    dispose: () => {
      disposed = true;
      active = false;
      saveEpoch += 1;
      externalSaveAttempt = undefined;
      pendingLeave = undefined;
      listeners.clear();
    },
  };
}
