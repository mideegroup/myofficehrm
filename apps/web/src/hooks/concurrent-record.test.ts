import { describe, expect, it, vi } from "vitest";

import { ApiError, ConcurrentModificationApiError } from "../services/api";
import {
  conflictAttribution,
  createConcurrentRecord,
  isDirty,
} from "./concurrent-record";

/**
 * The `useConcurrentRecord` engine's retry flow (`02` §10.1): save sends
 * the baseline rowversion; a 409 merges against `current`, applies the
 * auto-merge before the modal opens, and keep-mine retries with the
 * FRESH rowversion; take-theirs adopts `current`.
 */

interface Menu {
  id: string;
  rowversion: number;
  name: string;
  icon: string;
  updatedBy?: { id: string; name: string } | null;
}

const LOADED: Menu = { id: "m1", rowversion: 3, name: "Main", icon: "home" };

function conflict409(current: Menu): ConcurrentModificationApiError<Menu> {
  return new ConcurrentModificationApiError({
    code: "STUDIO_MENU_CONCURRENT_MODIFICATION",
    message: "modified",
    status: 409,
    requestId: "req-409",
    current,
  });
}

async function loaded(save: (draft: Menu, rv: number) => Promise<Menu>) {
  const controller = createConcurrentRecord<Menu>({
    load: () => Promise.resolve(LOADED),
    save,
  });
  await controller.load();
  return controller;
}

describe("concurrent record — save + 409 retry flow", () => {
  it("a clean save sends the baseline rowversion and rebases on the result", async () => {
    const save = vi.fn((draft: Menu) =>
      Promise.resolve({ ...draft, rowversion: 4 }),
    );
    const controller = await loaded(save);

    controller.setDraft((d) => ({ ...d, name: "Mine" }));
    expect(isDirty(controller.getState())).toBe(true);
    const outcome = await controller.save();

    expect(save).toHaveBeenCalledWith({ ...LOADED, name: "Mine" }, 3);
    expect(outcome).toEqual({
      status: "saved",
      record: { ...LOADED, name: "Mine", rowversion: 4 },
    });
    const state = controller.getState();
    expect(state.status).toBe("ready");
    expect(state.baseline?.rowversion).toBe(4);
    expect(isDirty(state)).toBe(false);
  });

  it("409 → merged draft applied before the modal, keep-mine retries with the fresh rowversion", async () => {
    const current: Menu = {
      ...LOADED,
      rowversion: 7,
      name: "Theirs",
      updatedBy: { id: "u2", name: "Dana" },
    };
    const save = vi
      .fn<(draft: Menu, rv: number) => Promise<Menu>>()
      .mockRejectedValueOnce(conflict409(current))
      .mockImplementationOnce((draft) =>
        Promise.resolve({ ...draft, rowversion: 8 }),
      );
    const controller = await loaded(save);

    controller.setDraft((d) => ({ ...d, name: "Mine", icon: "star" }));
    expect(await controller.save()).toEqual({ status: "conflict" });

    const opened = controller.getState();
    expect(opened.status).toBe("conflict");
    expect(opened.baseline).toEqual(current);
    // icon auto-applied, name provisionally mine, rowversion fresh.
    expect(opened.draft).toEqual({ ...current, name: "Mine", icon: "star" });
    expect(opened.conflict?.autoApplied).toEqual(["icon"]);
    expect(opened.conflict?.conflicts).toEqual([
      { field: "name", baseline: "Main", server: "Theirs", draft: "Mine" },
    ]);

    const outcome = await controller.keepMine();

    expect(save).toHaveBeenLastCalledWith(
      { ...current, name: "Mine", icon: "star" },
      7,
    );
    expect(outcome.status).toBe("saved");
    const settled = controller.getState();
    expect(settled.status).toBe("ready");
    expect(settled.conflict).toBeUndefined();
    expect(settled.baseline?.rowversion).toBe(8);
  });

  it("per-field take-theirs lands on the retry payload", async () => {
    const current: Menu = { ...LOADED, rowversion: 7, name: "Theirs" };
    const save = vi
      .fn<(draft: Menu, rv: number) => Promise<Menu>>()
      .mockRejectedValueOnce(conflict409(current))
      .mockImplementationOnce((draft) => Promise.resolve(draft));
    const controller = await loaded(save);

    controller.setDraft((d) => ({ ...d, name: "Mine", icon: "star" }));
    await controller.save();
    controller.resolveField("name", "theirs");
    await controller.keepMine();

    expect(save).toHaveBeenLastCalledWith(
      { ...current, name: "Theirs", icon: "star" },
      7,
    );
  });

  it("record-level take-theirs adopts current and discards the draft", async () => {
    const current: Menu = { ...LOADED, rowversion: 7, name: "Theirs" };
    const save = vi.fn().mockRejectedValueOnce(conflict409(current));
    const controller = await loaded(save);

    controller.setDraft((d) => ({ ...d, name: "Mine", icon: "star" }));
    await controller.save();
    controller.takeTheirs();

    const state = controller.getState();
    expect(state.status).toBe("ready");
    expect(state.draft).toEqual(current);
    expect(state.baseline).toEqual(current);
    expect(isDirty(state)).toBe(false);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("a second 409 during the retry re-runs the merge against the newer current", async () => {
    const first: Menu = { ...LOADED, rowversion: 7, name: "Theirs" };
    const second: Menu = { ...first, rowversion: 9, icon: "gear" };
    const save = vi
      .fn<(draft: Menu, rv: number) => Promise<Menu>>()
      .mockRejectedValueOnce(conflict409(first))
      .mockRejectedValueOnce(conflict409(second));
    const controller = await loaded(save);

    controller.setDraft((d) => ({ ...d, name: "Mine", icon: "star" }));
    await controller.save();
    expect(await controller.keepMine()).toEqual({ status: "conflict" });

    expect(save).toHaveBeenLastCalledWith(
      { ...first, name: "Mine", icon: "star" },
      7,
    );
    const state = controller.getState();
    expect(state.baseline?.rowversion).toBe(9);
    expect(state.conflict?.conflicts.map((c) => c.field)).toEqual(["icon"]);
    expect(state.draft).toMatchObject({ name: "Mine", icon: "star" });
  });

  it("dismiss keeps the resolved merge as the draft without saving", async () => {
    const current: Menu = { ...LOADED, rowversion: 7, name: "Theirs" };
    const save = vi.fn().mockRejectedValueOnce(conflict409(current));
    const controller = await loaded(save);

    controller.setDraft((d) => ({ ...d, name: "Mine" }));
    await controller.save();
    controller.resolveField("name", "theirs");
    controller.dismissConflict();

    const state = controller.getState();
    expect(state.status).toBe("ready");
    expect(state.draft).toEqual(current);
    expect(save).toHaveBeenCalledTimes(1);
  });

  it("cancel after dismiss restores the SERVER record, never the originally loaded one", async () => {
    /* The hierarchy panel's Cancel flow: both windows load the original
     * (name "Main"), the other window saves "Theirs", this window's
     * drafted "Mine" save conflicts. Dismissing keeps the merged draft
     * — but cancelling the edit must revert to the server's current
     * record (the controller's rebased baseline), not the load-time
     * original, or the reverted stale content would sit dirty with the
     * newer token and its save would silently overwrite "Theirs". */
    const current: Menu = { ...LOADED, rowversion: 7, name: "Theirs" };
    const save = vi.fn().mockRejectedValueOnce(conflict409(current));
    const controller = await loaded(save);

    controller.setDraft((d) => ({ ...d, name: "Mine" }));
    await controller.save();
    controller.dismissConflict();
    expect(controller.getState().draft?.name).toBe("Mine");

    controller.revertDraft();

    const state = controller.getState();
    expect(state.status).toBe("ready");
    expect(state.conflict).toBeUndefined();
    expect(state.baseline).toEqual(current);
    /* The reverted draft IS the server record — distinct from LOADED,
     * the originally loaded baseline, whose resurrection was the bug. */
    expect(state.draft).toEqual(current);
    expect(state.draft).not.toEqual(LOADED);
    expect(isDirty(state)).toBe(false);
  });

  it("cancel without a conflict reverts ordinary unsaved edits to the baseline", async () => {
    const controller = await loaded(vi.fn());

    controller.setDraft((d) => ({ ...d, name: "Mine", icon: "star" }));
    expect(isDirty(controller.getState())).toBe(true);

    controller.revertDraft();

    const state = controller.getState();
    expect(state.draft).toEqual(LOADED);
    expect(isDirty(state)).toBe(false);
  });

  it("a non-conflict failure lands on `error` — no modal", async () => {
    const failure = new ApiError({
      code: "VALIDATION_FAILED",
      message: "bad",
      status: 422,
    });
    const controller = await loaded(() => Promise.reject(failure));

    controller.setDraft((d) => ({ ...d, name: "" }));
    const outcome = await controller.save();

    expect(outcome).toEqual({ status: "error", error: failure });
    const state = controller.getState();
    expect(state.status).toBe("ready");
    expect(state.conflict).toBeUndefined();
    expect(state.error).toBe(failure);
  });

  it("a conflict WITHOUT `current` cannot merge — plain-error fallback, no modal", async () => {
    /* The server embeds the projection only for read-authorized callers
     * (CWE-862): the write-only or permission-revoked-mid-session edge
     * surfaces as a plain save failure instead of crashing the merge. */
    const bare = new ConcurrentModificationApiError({
      code: "STUDIO_MENU_CONCURRENT_MODIFICATION",
      message: "modified",
      status: 409,
      requestId: "req-409",
      current: undefined,
    });
    const controller = await loaded(() => Promise.reject(bare));

    controller.setDraft((d) => ({ ...d, name: "Mine" }));
    const outcome = await controller.save();

    expect(outcome).toEqual({ status: "error", error: bare });
    const state = controller.getState();
    expect(state.status).toBe("ready");
    expect(state.conflict).toBeUndefined();
    expect(state.draft?.name).toBe("Mine");
  });
});

describe("conflict attribution — who the modal names", () => {
  const me = "user-me";

  it("the signed-in user's own write → self (another window)", () => {
    expect(conflictAttribution({ id: me, name: "Me" }, me)).toEqual({
      kind: "self",
    });
  });

  it("another user's write → their name", () => {
    expect(conflictAttribution({ id: "user-2", name: "Ada" }, me)).toEqual({
      kind: "other",
      name: "Ada",
    });
  });

  it("no stored writer → the generic line", () => {
    expect(conflictAttribution(null, me)).toEqual({ kind: "unknown" });
    expect(conflictAttribution(undefined, me)).toEqual({ kind: "unknown" });
  });

  it("an unknown signed-in user never reads as self", () => {
    expect(conflictAttribution({ id: me, name: "Me" }, null)).toEqual({
      kind: "other",
      name: "Me",
    });
  });
});
