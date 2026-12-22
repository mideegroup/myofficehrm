import { describe, expect, it, vi } from "vitest";
import {
  assertRecordSheetProjections,
  createRecordSheetMachine,
  recordSheetDirty,
  recordSheetSaveAttemptBrand,
  type RecordSheetSaveAttempt,
  type RecordSheetSaveError,
  type RecordSheetSaveResult,
  type RecordSheetValues,
} from "./record-sheet-state";

const EDITABLE_KEYS = ["name", "email"] as const;
const INITIAL_BASELINE: RecordSheetValues = {
  name: "Aanya Rao",
  email: "aanya.rao@northstar.example",
};
const FALLBACK: RecordSheetSaveError = {
  title: "The profile could not be saved",
  description: "Try again in a moment.",
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function foreignSaveAttempt(): RecordSheetSaveAttempt {
  return { [recordSheetSaveAttemptBrand]: true };
}

function harness(
  save: (draft: RecordSheetValues) => Promise<RecordSheetSaveResult> = () =>
    Promise.resolve({ status: "conflict" }),
  adoptSavedBaseline = true,
) {
  let baseline = { ...INITIAL_BASELINE };
  let draft = { ...INITIAL_BASELINE };
  const baselineChanges: RecordSheetValues[] = [];
  const draftChanges: RecordSheetValues[] = [];
  const onSaved = vi.fn();
  const machine = createRecordSheetMachine({
    getEditableKeys: () => EDITABLE_KEYS,
    getBaseline: () => baseline,
    getDraft: () => draft,
    onBaselineChange: (next) => {
      baselineChanges.push(next);
      baseline = next;
    },
    onDraftChange: (next) => {
      draftChanges.push(next);
      draft = next;
    },
    getAdoptSavedBaseline: () => adoptSavedBaseline,
    onSave: save,
    getUnexpectedSaveError: () => FALLBACK,
    onSaved,
  });
  return {
    machine,
    onSaved,
    baselineChanges,
    draftChanges,
    get baseline() {
      return baseline;
    },
    get draft() {
      return draft;
    },
    setBaseline(next: RecordSheetValues) {
      baseline = next;
    },
    setDraft(next: RecordSheetValues) {
      draft = next;
    },
  };
}

function beginExternalSave(
  machine: ReturnType<typeof createRecordSheetMachine>,
): RecordSheetSaveAttempt {
  const attempt = machine.beginSave();
  expect(attempt).toBeDefined();
  if (attempt === undefined) {
    throw new Error("expected the external save attempt to be accepted");
  }
  return attempt;
}

describe("record sheet projection validation", () => {
  it("rejects duplicate editable keys", () => {
    expect(() =>
      assertRecordSheetProjections(INITIAL_BASELINE, INITIAL_BASELINE, [
        "name",
        "email",
        "name",
      ]),
    ).toThrow("RecordSheet editable keys must be unique");
  });

  it("rejects a missing editable key in either controlled projection", () => {
    const missingEmail = { name: "Aanya Rao" };

    expect(() =>
      assertRecordSheetProjections(
        missingEmail,
        INITIAL_BASELINE,
        EDITABLE_KEYS,
      ),
    ).toThrow("complete projections");
    expect(() =>
      assertRecordSheetProjections(
        INITIAL_BASELINE,
        missingEmail,
        EDITABLE_KEYS,
      ),
    ).toThrow("complete projections");
  });

  it("rejects extras and same-size key-set mismatches in either projection", () => {
    const withExtra = { ...INITIAL_BASELINE, employeeNumber: "E-1042" };
    const wrongKey = {
      name: INITIAL_BASELINE.name,
      employeeNumber: "E-1042",
    };

    for (const candidate of [withExtra, wrongKey]) {
      expect(() =>
        assertRecordSheetProjections(
          candidate,
          INITIAL_BASELINE,
          EDITABLE_KEYS,
        ),
      ).toThrow("RecordSheet");
      expect(() =>
        assertRecordSheetProjections(
          INITIAL_BASELINE,
          candidate,
          EDITABLE_KEYS,
        ),
      ).toThrow("RecordSheet");
    }
  });

  it("handles prototype-adjacent and empty-string keys as exact own keys", () => {
    const hostileKeys = ["__proto__", "constructor", ""] as const;
    const hostileBaseline: RecordSheetValues = {
      ["__proto__"]: "prototype-adjacent",
      constructor: "constructor-value",
      "": "empty-key",
    };
    const unchanged = { ...hostileBaseline };
    const changed = { ...hostileBaseline, ["__proto__"]: "edited" };

    expect(() =>
      assertRecordSheetProjections(hostileBaseline, unchanged, hostileKeys),
    ).not.toThrow();
    expect(
      recordSheetDirty(true, hostileBaseline, unchanged, hostileKeys),
    ).toBe(false);
    expect(recordSheetDirty(true, hostileBaseline, changed, hostileKeys)).toBe(
      true,
    );
    expect(Object.keys(changed).sort()).toEqual([...hostileKeys].sort());
    expect(Object.getPrototypeOf(changed)).toBe(Object.prototype);
    expect(() =>
      assertRecordSheetProjections(
        hostileBaseline,
        { constructor: "constructor-value", "": "empty-key" },
        hostileKeys,
      ),
    ).toThrow("complete projections");
  });
});

describe("record sheet state — controlled edit and guard transitions", () => {
  it("is clean initially; editable controlled-draft mutation is dirty while fixed facts cannot edit", () => {
    const h = harness();
    expect(h.machine.getState()).toMatchObject({
      editing: false,
      dirty: false,
      savePending: false,
      saveError: undefined,
      leavePending: false,
    });

    h.machine.changeField("name", "Nimmi Rao");
    expect(h.draft).toEqual(INITIAL_BASELINE);

    h.machine.startEdit();
    const draftChangeCount = h.draftChanges.length;
    h.machine.changeField("employeeNumber", "E-1042");
    expect(h.draftChanges).toHaveLength(draftChangeCount);
    expect(h.machine.getState().dirty).toBe(false);

    h.machine.changeField("name", "Nimmi Rao");
    expect(h.draft).toEqual({ ...INITIAL_BASELINE, name: "Nimmi Rao" });
    expect(h.machine.getState().dirty).toBe(true);
  });

  it("edit start requests a draft reset to the current baseline", () => {
    const h = harness();
    h.setDraft({ ...INITIAL_BASELINE, name: "stale controlled value" });

    h.machine.startEdit();

    expect(h.draftChanges.at(-1)).toEqual(INITIAL_BASELINE);
    expect(h.draft).toEqual(INITIAL_BASELINE);
    expect(h.machine.getState().editing).toBe(true);
  });

  it("cancel discards into the newest current baseline, including one advanced after edit start", () => {
    const h = harness();
    h.machine.startEdit();
    h.machine.changeField("name", "Nimmi Rao");
    const newer = { ...INITIAL_BASELINE, name: "Aanya Rao-Kulasekara" };
    h.setBaseline(newer);

    h.machine.cancelEdit();

    expect(h.draft).toEqual(newer);
    expect(h.draft).not.toEqual(INITIAL_BASELINE);
    expect(h.machine.getState()).toMatchObject({
      editing: false,
      dirty: false,
      saveError: undefined,
    });
  });

  it("clean leave proceeds; dirty leave defers; Discard executes exactly once", () => {
    const h = harness();
    const cleanLeave = vi.fn();
    expect(h.machine.requestLeave(cleanLeave)).toBe(true);
    expect(cleanLeave).toHaveBeenCalledTimes(1);

    h.machine.startEdit();
    h.machine.changeField("name", "Nimmi Rao");
    const dirtyLeave = vi.fn();
    expect(h.machine.requestLeave(dirtyLeave)).toBe(false);
    expect(dirtyLeave).not.toHaveBeenCalled();
    expect(h.machine.getState().leavePending).toBe(true);

    h.machine.discardPendingLeave();
    h.machine.discardPendingLeave();

    expect(dirtyLeave).toHaveBeenCalledTimes(1);
    expect(h.draft).toEqual(INITIAL_BASELINE);
    expect(h.machine.getState()).toMatchObject({
      editing: false,
      dirty: false,
      leavePending: false,
    });
  });

  it("Keep editing drops the deferred leave without executing it", () => {
    const h = harness();
    h.machine.startEdit();
    h.machine.changeField("email", "nimmi@northstar.example");
    const leave = vi.fn();
    h.machine.requestLeave(leave);

    h.machine.keepEditing();

    expect(leave).not.toHaveBeenCalled();
    expect(h.machine.getState()).toMatchObject({
      editing: true,
      dirty: true,
      leavePending: false,
    });
    expect(h.draft.email).toBe("nimmi@northstar.example");
  });

  it("a clean tab-switch leave with exitEdit leaves edit mode and executes immediately", () => {
    const h = harness();
    h.machine.startEdit();
    expect(h.machine.getState()).toMatchObject({
      editing: true,
      dirty: false,
    });
    const switchTab = vi.fn();

    expect(h.machine.requestLeave(switchTab, { exitEdit: true })).toBe(true);

    expect(switchTab).toHaveBeenCalledTimes(1);
    expect(h.machine.getState()).toMatchObject({
      editing: false,
      dirty: false,
      leavePending: false,
    });
    expect(h.draft).toEqual(INITIAL_BASELINE);
  });
});

describe("record sheet state — save settlement", () => {
  it("save-pending freezes save/cancel/leave and drops rather than queues leave attempts", async () => {
    const pending = deferred<RecordSheetSaveResult>();
    const save = vi.fn(() => pending.promise);
    const h = harness(save);
    h.machine.startEdit();
    h.machine.changeField("name", "Nimmi Rao");

    const first = h.machine.save();
    expect(h.machine.getState().savePending).toBe(true);

    const leave = vi.fn();
    expect(h.machine.requestLeave(leave)).toBe(false);
    expect(leave).not.toHaveBeenCalled();
    expect(h.machine.getState().leavePending).toBe(false);

    h.machine.cancelEdit();
    expect(h.machine.getState().editing).toBe(true);
    h.machine.changeField("email", "blocked@northstar.example");
    expect(h.draft.email).toBe(INITIAL_BASELINE.email);
    void h.machine.save();
    expect(save).toHaveBeenCalledTimes(1);
    expect(h.machine.beginSave()).toBeUndefined();

    pending.resolve({
      status: "saved",
      baseline: { ...INITIAL_BASELINE, name: "Nimmi Rao" },
    });
    await first;
    expect(h.machine.getState()).toMatchObject({
      editing: false,
      savePending: false,
    });
    h.machine.completeSave({ status: "conflict" }, foreignSaveAttempt());
    expect(h.machine.getState().editing).toBe(false);
  });

  it("beginning a retry clears the previous error immediately", async () => {
    const retry = deferred<RecordSheetSaveResult>();
    const failure: RecordSheetSaveError = {
      title: "Work email is already in use",
    };
    const save = vi
      .fn<() => Promise<RecordSheetSaveResult>>()
      .mockResolvedValueOnce({ status: "error", error: failure })
      .mockImplementationOnce(() => retry.promise);
    const h = harness(save);
    h.machine.startEdit();
    h.machine.changeField("email", "taken@northstar.example");
    await h.machine.save();
    expect(h.machine.getState().saveError).toBe(failure);

    const retryPromise = h.machine.save();

    expect(h.machine.getState().savePending).toBe(true);
    expect(h.machine.getState().saveError).toBeUndefined();
    retry.resolve({ status: "conflict" });
    await retryPromise;
  });

  it("saved adopts the returned authoritative baseline, exits to read mode, and emits the success effect", async () => {
    const authoritative = {
      name: "Nimmi Rao",
      email: "nimmi@northstar.example",
    };
    const h = harness(() =>
      Promise.resolve({ status: "saved", baseline: authoritative }),
    );
    h.machine.startEdit();
    h.machine.changeField("name", "Nimmi Rao");

    await h.machine.save();

    expect(h.baseline).toBe(authoritative);
    expect(h.draft).toBe(authoritative);
    expect(h.baselineChanges.at(-1)).toBe(authoritative);
    expect(h.draftChanges.at(-1)).toBe(authoritative);
    expect(h.onSaved).toHaveBeenCalledTimes(1);
    expect(h.machine.getState()).toMatchObject({
      editing: false,
      dirty: false,
      savePending: false,
      saveError: undefined,
    });
  });

  it("validates saved settlement without writing callbacks when the persistence owner rebases", async () => {
    const authoritative = {
      name: "Server-normalized name",
      email: "nimmi@northstar.example",
    };
    const h = harness(
      () => Promise.resolve({ status: "saved", baseline: authoritative }),
      false,
    );
    h.machine.startEdit();
    h.machine.changeField("name", "Nimmi Rao");
    const draftBefore = h.draft;
    const baselineChangesBefore = h.baselineChanges.length;
    const draftChangesBefore = h.draftChanges.length;

    await h.machine.save();

    expect(h.baseline).toEqual(INITIAL_BASELINE);
    expect(h.draft).toBe(draftBefore);
    expect(h.baselineChanges).toHaveLength(baselineChangesBefore);
    expect(h.draftChanges).toHaveLength(draftChangesBefore);
    expect(h.onSaved).toHaveBeenCalledTimes(1);
    expect(h.machine.getState()).toMatchObject({
      editing: false,
      savePending: false,
      saveError: undefined,
    });
  });

  it.each([
    ["an incomplete projection", { name: "Nimmi Rao" }],
    [
      "a projection carrying an extra key",
      {
        name: "Nimmi Rao",
        email: "nimmi@northstar.example",
        employeeNumber: "E-1042",
      },
    ],
  ])(
    "rejects a saved authoritative baseline with %s instead of adopting it",
    async (_label, invalidBaseline) => {
      const h = harness(() =>
        Promise.resolve({ status: "saved", baseline: invalidBaseline }),
      );
      h.machine.startEdit();
      h.machine.changeField("name", "Nimmi Rao");
      const draftBefore = h.draft;

      await h.machine.save();

      expect(h.baseline).toEqual(INITIAL_BASELINE);
      expect(h.draft).toBe(draftBefore);
      expect(h.onSaved).not.toHaveBeenCalled();
      expect(h.machine.getState()).toMatchObject({
        editing: true,
        savePending: false,
        saveError: FALLBACK,
      });
    },
  );

  it("conflict remains editing with no error effect and preserves controlled values", async () => {
    const h = harness(() => Promise.resolve({ status: "conflict" }));
    h.machine.startEdit();
    h.machine.changeField("name", "Nimmi Rao");
    const baselineBefore = h.baseline;
    const draftBefore = h.draft;

    await h.machine.save();

    expect(h.machine.getState()).toMatchObject({
      editing: true,
      savePending: false,
      saveError: undefined,
    });
    expect(h.baseline).toBe(baselineBefore);
    expect(h.draft).toBe(draftBefore);
    expect(h.onSaved).not.toHaveBeenCalled();
  });

  it("error preserves editing/draft and stores the supplied user-safe object", async () => {
    const failure: RecordSheetSaveError = {
      title: "Choose a valid department",
      items: ["Department is required."],
    };
    const h = harness(() =>
      Promise.resolve({ status: "error", error: failure }),
    );
    h.machine.startEdit();
    h.machine.changeField("name", "Nimmi Rao");
    const draftBefore = h.draft;

    await h.machine.save();

    expect(h.machine.getState()).toMatchObject({
      editing: true,
      savePending: false,
      saveError: failure,
    });
    expect(h.draft).toBe(draftBefore);
  });

  it("a rejecting handler maps only to the caller-supplied fallback, never the thrown value", async () => {
    const thrown = new Error("raw transport detail that must not render");
    const h = harness(() => Promise.reject(thrown));
    h.machine.startEdit();
    h.machine.changeField("name", "Nimmi Rao");

    await h.machine.save();

    expect(h.machine.getState().saveError).toBe(FALLBACK);
    expect(h.machine.getState().saveError).not.toEqual(
      expect.objectContaining({ title: thrown.message }),
    );
    expect(h.machine.getState().editing).toBe(true);
  });

  it("an externally begun conflict retry freezes lanes and completeSave applies the same terminal transitions as the Save button", () => {
    const save = vi.fn(() => Promise.resolve({ status: "conflict" as const }));
    const h = harness(save);
    h.machine.startEdit();
    h.machine.changeField("name", "Nimmi Rao");

    const conflictAttempt = beginExternalSave(h.machine);

    expect(h.machine.getState()).toMatchObject({
      editing: true,
      savePending: true,
      saveError: undefined,
    });
    const leave = vi.fn();
    expect(h.machine.requestLeave(leave)).toBe(false);
    expect(leave).not.toHaveBeenCalled();
    expect(h.machine.getState().leavePending).toBe(false);

    h.machine.cancelEdit();
    expect(h.machine.getState().editing).toBe(true);
    h.machine.changeField("email", "blocked@northstar.example");
    expect(h.draft.email).toBe(INITIAL_BASELINE.email);
    void h.machine.save();
    expect(save).not.toHaveBeenCalled();

    h.machine.completeSave({ status: "conflict" }, conflictAttempt);
    expect(h.machine.getState()).toMatchObject({
      editing: true,
      savePending: false,
      saveError: undefined,
    });

    const failure = { title: "The merge retry could not be saved" };
    const errorAttempt = beginExternalSave(h.machine);
    expect(h.machine.getState().savePending).toBe(true);
    h.machine.completeSave({ status: "error", error: failure }, errorAttempt);
    expect(h.machine.getState()).toMatchObject({
      editing: true,
      savePending: false,
      saveError: failure,
    });

    const authoritative = { ...INITIAL_BASELINE, name: "Nimmi Rao" };
    const savedAttempt = beginExternalSave(h.machine);
    expect(h.machine.getState().saveError).toBeUndefined();
    h.machine.completeSave(
      { status: "saved", baseline: authoritative },
      savedAttempt,
    );
    expect(h.baseline).toBe(authoritative);
    expect(h.draft).toBe(authoritative);
    expect(h.machine.getState()).toMatchObject({
      editing: false,
      dirty: false,
      savePending: false,
      saveError: undefined,
    });
    expect(h.onSaved).toHaveBeenCalledTimes(1);
  });

  it("ignores a completion from an older external attempt after reset and a newer begin", () => {
    const h = harness();
    h.machine.startEdit();
    h.machine.changeField("name", "Retry A draft");
    const attemptA = beginExternalSave(h.machine);

    h.machine.reset();
    h.machine.startEdit();
    h.machine.changeField("name", "Retry B draft");
    const attemptB = beginExternalSave(h.machine);
    expect(attemptB).not.toBe(attemptA);

    h.machine.completeSave(
      {
        status: "saved",
        baseline: {
          ...INITIAL_BASELINE,
          name: "STALE RETRY A",
        },
      },
      attemptA,
    );

    expect(h.baseline).toEqual(INITIAL_BASELINE);
    expect(h.draft.name).toBe("Retry B draft");
    expect(h.onSaved).not.toHaveBeenCalled();
    expect(h.machine.getState()).toMatchObject({
      editing: true,
      dirty: true,
      savePending: true,
    });

    const authoritativeB = {
      ...INITIAL_BASELINE,
      name: "Retry B authoritative",
    };
    h.machine.completeSave(
      { status: "saved", baseline: authoritativeB },
      attemptB,
    );

    expect(h.baseline).toBe(authoritativeB);
    expect(h.draft).toBe(authoritativeB);
    expect(h.onSaved).toHaveBeenCalledTimes(1);
    expect(h.machine.getState()).toMatchObject({
      editing: false,
      dirty: false,
      savePending: false,
    });
  });

  it("rejects overlapping external begins and foreign completion tokens without settling the active attempt", () => {
    const h = harness();
    h.machine.startEdit();
    h.machine.changeField("name", "Nimmi Rao");
    const attemptA = beginExternalSave(h.machine);

    expect(h.machine.beginSave()).toBeUndefined();
    /* Because the overlapping begin is rejected, a request erroneously
     * started anyway has no valid token; even a structurally branded foreign
     * object cannot settle the active attempt. */
    h.machine.completeSave(
      {
        status: "saved",
        baseline: {
          ...INITIAL_BASELINE,
          name: "Foreign overlapping request",
        },
      },
      foreignSaveAttempt(),
    );

    expect(h.baseline).toEqual(INITIAL_BASELINE);
    expect(h.draft.name).toBe("Nimmi Rao");
    expect(h.onSaved).not.toHaveBeenCalled();
    expect(h.machine.getState().savePending).toBe(true);

    h.machine.completeSave({ status: "conflict" }, attemptA);
    expect(h.machine.getState()).toMatchObject({
      editing: true,
      savePending: false,
      saveError: undefined,
    });

    h.machine.completeSave(
      {
        status: "saved",
        baseline: { ...INITIAL_BASELINE, name: "Repeated completion" },
      },
      attemptA,
    );
    expect(h.baseline).toEqual(INITIAL_BASELINE);
    expect(h.onSaved).not.toHaveBeenCalled();
  });

  it("an external saved completion carrying a malformed authoritative baseline is rejected without freezing the retry lane", () => {
    const h = harness();
    h.machine.startEdit();
    h.machine.changeField("name", "Nimmi Rao");
    const draftBefore = h.draft;

    const attempt = beginExternalSave(h.machine);
    h.machine.completeSave(
      {
        status: "saved",
        baseline: { name: "Nimmi Rao" },
      },
      attempt,
    );

    expect(h.baseline).toEqual(INITIAL_BASELINE);
    expect(h.draft).toBe(draftBefore);
    expect(h.onSaved).not.toHaveBeenCalled();
    expect(h.machine.getState()).toMatchObject({
      editing: true,
      savePending: false,
      saveError: FALLBACK,
    });
  });

  it.each([
    null,
    undefined,
    { status: "unknown" },
    { status: "error" },
    { status: "error", error: {} },
    { status: "error", error: { title: 42 } },
  ])(
    "malformed external completion %# settles through the localized fallback without freezing the lane",
    (malformed) => {
      const h = harness();
      h.machine.startEdit();
      h.machine.changeField("name", "Nimmi Rao");
      const draftBefore = h.draft;
      const attempt = beginExternalSave(h.machine);

      h.machine.completeSave(
        malformed as unknown as RecordSheetSaveResult,
        attempt,
      );

      expect(h.baseline).toEqual(INITIAL_BASELINE);
      expect(h.draft).toBe(draftBefore);
      expect(h.onSaved).not.toHaveBeenCalled();
      expect(h.machine.getState()).toMatchObject({
        editing: true,
        savePending: false,
        saveError: FALLBACK,
      });

      const retry = beginExternalSave(h.machine);
      h.machine.completeSave({ status: "conflict" }, retry);
      expect(h.machine.getState().savePending).toBe(false);
    },
  );

  it("completeSave without an active external begin is ignored", () => {
    const h = harness();
    h.machine.startEdit();
    h.machine.changeField("name", "Nimmi Rao");
    const authoritative = { ...INITIAL_BASELINE, name: "Late writer" };

    h.machine.completeSave(
      { status: "saved", baseline: authoritative },
      foreignSaveAttempt(),
    );

    expect(h.baseline).toEqual(INITIAL_BASELINE);
    expect(h.draft.name).toBe("Nimmi Rao");
    expect(h.onSaved).not.toHaveBeenCalled();
    expect(h.machine.getState()).toMatchObject({
      editing: true,
      dirty: true,
      savePending: false,
    });
  });

  it("a terminal external completion after close/reset is stale and ignored", () => {
    const h = harness();
    h.machine.startEdit();
    h.machine.changeField("name", "Nimmi Rao");
    const attempt = beginExternalSave(h.machine);
    expect(h.machine.getState().savePending).toBe(true);

    h.machine.reset();
    expect(h.machine.getState()).toMatchObject({
      editing: false,
      dirty: false,
      savePending: false,
      leavePending: false,
    });

    h.machine.completeSave(
      {
        status: "saved",
        baseline: { ...INITIAL_BASELINE, name: "Late writer" },
      },
      attempt,
    );

    expect(h.baseline).toEqual(INITIAL_BASELINE);
    expect(h.onSaved).not.toHaveBeenCalled();
    expect(h.machine.getState()).toMatchObject({
      editing: false,
      dirty: false,
      savePending: false,
    });

    expect(h.machine.beginSave()).toBeUndefined();
    expect(h.machine.getState().savePending).toBe(false);
  });

  it("dispose invalidates an active external completion token", () => {
    const h = harness();
    h.machine.startEdit();
    h.machine.changeField("name", "Nimmi Rao");
    const attempt = beginExternalSave(h.machine);

    h.machine.dispose();
    h.machine.completeSave(
      {
        status: "saved",
        baseline: { ...INITIAL_BASELINE, name: "Disposed writer" },
      },
      attempt,
    );

    expect(h.baseline).toEqual(INITIAL_BASELINE);
    expect(h.onSaved).not.toHaveBeenCalled();
  });

  it("record-key/close reset clears edit/error/pending state and never carries dirtiness", async () => {
    const pending = deferred<RecordSheetSaveResult>();
    const h = harness(() => pending.promise);
    h.machine.startEdit();
    h.machine.changeField("name", "Nimmi Rao");
    const savePromise = h.machine.save();
    expect(h.machine.getState().savePending).toBe(true);

    h.machine.reset();

    expect(h.machine.getState()).toMatchObject({
      editing: false,
      dirty: false,
      savePending: false,
      saveError: undefined,
      leavePending: false,
    });

    pending.resolve({
      status: "saved",
      baseline: { ...INITIAL_BASELINE, name: "late writer" },
    });
    await savePromise;
    expect(h.baseline.name).toBe(INITIAL_BASELINE.name);
    expect(h.onSaved).not.toHaveBeenCalled();

    h.machine.startEdit();
    expect(h.draft).toEqual(INITIAL_BASELINE);
    expect(h.machine.getState().dirty).toBe(false);
  });

  it("dispose invalidates an in-flight built-in completion and removes listeners", async () => {
    const pending = deferred<RecordSheetSaveResult>();
    const h = harness(() => pending.promise);
    const listener = vi.fn();
    h.machine.subscribe(listener);
    h.machine.startEdit();
    h.machine.changeField("name", "Nimmi Rao");
    const savePromise = h.machine.save();
    const listenerCallsBeforeDispose = listener.mock.calls.length;

    h.machine.dispose();
    pending.resolve({
      status: "saved",
      baseline: { ...INITIAL_BASELINE, name: "Late writer" },
    });
    await savePromise;

    expect(h.baseline).toEqual(INITIAL_BASELINE);
    expect(h.onSaved).not.toHaveBeenCalled();
    expect(listener.mock.calls.length).toBe(listenerCallsBeforeDispose);
  });
});
