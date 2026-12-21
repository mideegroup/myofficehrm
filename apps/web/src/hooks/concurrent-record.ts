import type { RowversionedView } from "@myofficehrm/contracts";

import {
  applyResolutions,
  mergeDraft,
  valuesEqual,
  type ConflictChoice,
  type ConflictResolutions,
  type FieldConflict,
} from "../lib/merge-draft";
import { isConcurrentModificationApiError } from "../services/api";

/**
 * The `useConcurrentRecord` engine (`02` §10.1/§11) — framework-free so
 * the save → 409 → merge → retry loop is unit-testable; the hook is a
 * thin `useSyncExternalStore` binding over it.
 *
 * Loop: `save()` sends the draft with the baseline's `rowversion`. A
 * 409 carrying `current` makes `current` the new baseline (its
 * rowversion is what the retry sends), applies the auto-merge to the
 * draft BEFORE the modal opens, and opens the conflict. The user then
 * takes theirs (draft := current), or keeps mine (per-field choices
 * land on the merged draft and the save retries). A second 409 during
 * the retry simply runs the loop again against the newer `current`.
 */

export interface ConcurrentRecordOptions<T extends RowversionedView> {
  load: () => Promise<T>;
  /** Persist `draft` with `expectedRowversion` in the request body;
   *  resolves with the saved record's read DTO. */
  save: (draft: T, expectedRowversion: number) => Promise<T>;
}

export interface ConcurrentRecordConflict<T> {
  /** The 409's `current` — the server record as it stands now. */
  current: T;
  autoApplied: (keyof T)[];
  conflicts: FieldConflict<T>[];
  resolutions: ConflictResolutions<T>;
}

export type ConcurrentRecordStatus =
  "idle" | "loading" | "ready" | "saving" | "conflict";

export interface ConcurrentRecordState<T> {
  status: ConcurrentRecordStatus;
  baseline: T | undefined;
  draft: T | undefined;
  conflict: ConcurrentRecordConflict<T> | undefined;
  /** The last load/save failure that was NOT a concurrency conflict. */
  error: unknown;
}

export type SaveOutcome<T> =
  | { status: "saved"; record: T }
  | { status: "conflict" }
  | { status: "error"; error: unknown };

export interface ConcurrentRecordController<T extends RowversionedView> {
  getState: () => ConcurrentRecordState<T>;
  subscribe: (listener: () => void) => () => void;
  load: () => Promise<void>;
  setDraft: (next: T | ((draft: T) => T)) => void;
  save: () => Promise<SaveOutcome<T>>;
  resolveField: (field: keyof T, choice: ConflictChoice) => void;
  /** Record-level take-theirs: adopt `current`, discard the draft. */
  takeTheirs: () => void;
  /** Keep-mine: land the merged draft + per-field choices and retry. */
  keepMine: () => Promise<SaveOutcome<T>>;
  /** Close without saving — the resolved merge stays as the draft. */
  dismissConflict: () => void;
  /** Discard unsaved edits: the draft resets to the CURRENT baseline.
   *  After a dismissed conflict that baseline is the server's record —
   *  never the originally loaded one — so reverting can never resurrect
   *  overwritten state as a dirty draft. */
  revertDraft: () => void;
}

export function isDirty<T>(state: ConcurrentRecordState<T>): boolean {
  return !valuesEqual(state.baseline, state.draft);
}

/** Who the conflict modal names: the signed-in user's own other window,
 *  another named user, or an unattributed writer (no stored stamp). */
export type ConflictAttribution =
  { kind: "self" } | { kind: "other"; name: string } | { kind: "unknown" };

export function conflictAttribution(
  updatedBy: RowversionedView["updatedBy"],
  currentUserId: string | null | undefined,
): ConflictAttribution {
  if (updatedBy === null || updatedBy === undefined) return { kind: "unknown" };
  if (currentUserId != null && updatedBy.id === currentUserId)
    return { kind: "self" };
  return { kind: "other", name: updatedBy.name };
}

export function createConcurrentRecord<T extends RowversionedView>(
  options: ConcurrentRecordOptions<T>,
): ConcurrentRecordController<T> {
  let state: ConcurrentRecordState<T> = {
    status: "idle",
    baseline: undefined,
    draft: undefined,
    conflict: undefined,
    error: undefined,
  };
  const listeners = new Set<() => void>();
  const set = (patch: Partial<ConcurrentRecordState<T>>) => {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };

  /** The draft with the open conflict's choices applied. */
  const resolvedDraft = (): T | undefined => {
    const { draft, conflict } = state;
    return draft === undefined || conflict === undefined
      ? draft
      : applyResolutions(draft, conflict.conflicts, conflict.resolutions);
  };

  const save = async (): Promise<SaveOutcome<T>> => {
    const { baseline, draft } = state;
    if (baseline === undefined || draft === undefined) {
      const error = new Error("useConcurrentRecord: save() before load()");
      set({ error });
      return { status: "error", error };
    }
    set({ status: "saving", error: undefined });
    try {
      const record = await options.save(draft, baseline.rowversion);
      set({
        status: "ready",
        baseline: record,
        draft: record,
        conflict: undefined,
      });
      return { status: "saved", record };
    } catch (error) {
      /* A conflict without `current` cannot merge — the server embeds
       * the projection only for read-authorized callers, and the merge
       * needs the fresh record. Interactive editors always hold the
       * read key (the edit started from a read), so this is the
       * permission-revoked-mid-session edge: surface it as a plain
       * save failure rather than crashing the merge. */
      if (
        !isConcurrentModificationApiError(error) ||
        error.current === undefined
      ) {
        set({ status: "ready", error });
        return { status: "error", error };
      }
      const current = error.current as T;
      const merge = mergeDraft(baseline, draft, current);
      set({
        status: "conflict",
        baseline: current,
        draft: merge.merged,
        conflict: {
          current,
          autoApplied: merge.autoApplied,
          conflicts: merge.conflicts,
          resolutions: {},
        },
      });
      return { status: "conflict" };
    }
  };

  return {
    getState: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    load: async () => {
      set({ status: "loading", error: undefined });
      try {
        const record = await options.load();
        set({
          status: "ready",
          baseline: record,
          draft: record,
          conflict: undefined,
        });
      } catch (error) {
        set({ status: state.baseline === undefined ? "idle" : "ready", error });
      }
    },
    setDraft: (next) => {
      const { draft } = state;
      if (draft === undefined) return;
      set({
        draft:
          typeof next === "function" ? (next as (draft: T) => T)(draft) : next,
      });
    },
    save,
    resolveField: (field, choice) => {
      const { conflict } = state;
      if (conflict === undefined) return;
      set({
        conflict: {
          ...conflict,
          resolutions: { ...conflict.resolutions, [field]: choice },
        },
      });
    },
    takeTheirs: () => {
      const { conflict } = state;
      if (conflict === undefined) return;
      set({
        status: "ready",
        baseline: conflict.current,
        draft: conflict.current,
        conflict: undefined,
      });
    },
    keepMine: () => {
      set({ status: "ready", draft: resolvedDraft(), conflict: undefined });
      return save();
    },
    dismissConflict: () => {
      if (state.conflict === undefined) return;
      set({ status: "ready", draft: resolvedDraft(), conflict: undefined });
    },
    revertDraft: () => {
      const { baseline } = state;
      if (baseline === undefined) return;
      set({ status: "ready", draft: baseline, conflict: undefined });
    },
  };
}
