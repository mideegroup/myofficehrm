import { describe, expect, it } from "vitest";

import {
  EMPTY_JSON_BUFFER,
  editJsonBuffer,
  reconcileJsonBuffer,
  seedJsonBuffer,
} from "./menu-json-buffer";

const EMPTY_ITEMS = JSON.stringify([], null, 2);
const ALPHA_ITEMS = JSON.stringify(
  [{ key: "alpha-link", label: "Alpha", position: 1 }],
  null,
  2,
);
const BETA_ITEMS = JSON.stringify(
  [{ key: "beta-link", label: "Beta", position: 1 }],
  null,
  2,
);

describe("seedJsonBuffer / editJsonBuffer", () => {
  it("seeds owner, seed, and text together", () => {
    const state = seedJsonBuffer("alpha-id", ALPHA_ITEMS);
    expect(state).toEqual({
      ownerId: "alpha-id",
      seed: ALPHA_ITEMS,
      text: ALPHA_ITEMS,
    });
  });

  it("edits move only the text — ownership and seed are the edit's identity", () => {
    const seeded = seedJsonBuffer("alpha-id", ALPHA_ITEMS);
    const edited = editJsonBuffer(seeded, `${ALPHA_ITEMS}\n// wip`);
    expect(edited.ownerId).toBe("alpha-id");
    expect(edited.seed).toBe(ALPHA_ITEMS);
    expect(edited.text).not.toBe(ALPHA_ITEMS);
  });
});

describe("reconcileJsonBuffer — cross-record ownership", () => {
  it("reseeds when the record switches underneath an open JSON view", () => {
    const alpha = seedJsonBuffer("alpha-id", ALPHA_ITEMS);
    const next = reconcileJsonBuffer(alpha, "beta-id", BETA_ITEMS);
    expect(next).toEqual({
      ownerId: "beta-id",
      seed: BETA_ITEMS,
      text: BETA_ITEMS,
    });
  });

  it("restamps ownership even when the replacement text is byte-identical — the identical-menus regression", () => {
    /* Alpha and Beta are BOTH empty: switching Alpha → Beta reseeds to
     * the same "[]" text. Ownership must still move to Beta, or edits
     * typed on Beta would present as Alpha's when the user switches
     * back — and apply+save would write them into Alpha. */
    const alpha = seedJsonBuffer("alpha-id", EMPTY_ITEMS);
    const onBeta = reconcileJsonBuffer(alpha, "beta-id", EMPTY_ITEMS);
    expect(onBeta.ownerId).toBe("beta-id");
    expect(onBeta.text).toBe(EMPTY_ITEMS);

    /* The user types a valid item while looking at Beta, does NOT apply,
     * then switches back to Alpha: the buffer belongs to Beta, so the
     * foreign rule reseeds — the edits never present as Alpha's. */
    const typedOnBeta = editJsonBuffer(
      onBeta,
      JSON.stringify([{ key: "x", label: "X", position: 1 }], null, 2),
    );
    const backOnAlpha = reconcileJsonBuffer(
      typedOnBeta,
      "alpha-id",
      EMPTY_ITEMS,
    );
    expect(backOnAlpha.ownerId).toBe("alpha-id");
    expect(backOnAlpha.text).toBe(EMPTY_ITEMS);
  });

  it("drops a foreign buffer even when the user edited it — those edits describe another record", () => {
    const alpha = seedJsonBuffer("alpha-id", ALPHA_ITEMS);
    const edited = editJsonBuffer(alpha, `${ALPHA_ITEMS}\n// wip`);
    const next = reconcileJsonBuffer(edited, "beta-id", BETA_ITEMS);
    expect(next.text).toBe(BETA_ITEMS);
    expect(next.ownerId).toBe("beta-id");
  });

  it("a blank buffer still reseeds on a record switch — safety dominates preservation", () => {
    const alpha = seedJsonBuffer("alpha-id", ALPHA_ITEMS);
    const cleared = editJsonBuffer(alpha, "");
    const next = reconcileJsonBuffer(cleared, "beta-id", BETA_ITEMS);
    expect(next.text).toBe(BETA_ITEMS);
  });

  it("initialization: an unstamped buffer never matches the displayed record", () => {
    const next = reconcileJsonBuffer(
      EMPTY_JSON_BUFFER,
      "alpha-id",
      ALPHA_ITEMS,
    );
    expect(next).toEqual({
      ownerId: "alpha-id",
      seed: ALPHA_ITEMS,
      text: ALPHA_ITEMS,
    });
  });
});

describe("reconcileJsonBuffer — same-record preservation and reconciliation", () => {
  it("preserves an edited buffer across same-record refetches", () => {
    const alpha = seedJsonBuffer("alpha-id", ALPHA_ITEMS);
    const edited = editJsonBuffer(alpha, `${ALPHA_ITEMS}\n// wip`);
    const refetched = JSON.stringify(
      [{ key: "alpha-link", label: "Alpha renamed", position: 1 }],
      null,
      2,
    );
    expect(reconcileJsonBuffer(edited, "alpha-id", refetched)).toBe(edited);
  });

  it("preserves a user-cleared buffer — Select All–Delete stays blank", () => {
    const alpha = seedJsonBuffer("alpha-id", ALPHA_ITEMS);
    const cleared = editJsonBuffer(alpha, "");
    expect(reconcileJsonBuffer(cleared, "alpha-id", ALPHA_ITEMS)).toBe(cleared);
  });

  it("reconciles a buffer reverted exactly to its seed — the saved-item regression", () => {
    /* Empty draft seeded at "[]"; the user types an item WITHOUT
     * applying, then adds a different item through the tree and saves —
     * the record now has the tree item while the textarea still holds
     * the unapplied edit. Reverting the textarea to "[]" makes it byte-
     * identical to the seed: nothing user-authored remains, so the
     * buffer follows the record — applying must never delete the saved
     * item. */
    const seeded = seedJsonBuffer("draft-id", EMPTY_ITEMS);
    const typed = editJsonBuffer(
      seeded,
      JSON.stringify([{ key: "typed", label: "T", position: 1 }], null, 2),
    );
    const savedItems = JSON.stringify(
      [{ key: "tree-added", label: "Saved", position: 1 }],
      null,
      2,
    );
    /* Mid-edit refetch: the edit is preserved. */
    expect(reconcileJsonBuffer(typed, "draft-id", savedItems)).toBe(typed);
    /* The user undoes their JSON edit back to the seed. */
    const reverted = editJsonBuffer(typed, EMPTY_ITEMS);
    expect(reverted.text).toBe(reverted.seed);
    /* Clean again — the buffer reconciles to the saved items. */
    const reconciled = reconcileJsonBuffer(reverted, "draft-id", savedItems);
    expect(reconciled.text).toBe(savedItems);
    expect(reconciled.ownerId).toBe("draft-id");
  });

  it("a clean buffer follows same-record refetches", () => {
    const alpha = seedJsonBuffer("alpha-id", ALPHA_ITEMS);
    const refetched = JSON.stringify(
      [{ key: "alpha-link", label: "Alpha renamed", position: 1 }],
      null,
      2,
    );
    const next = reconcileJsonBuffer(alpha, "alpha-id", refetched);
    expect(next.text).toBe(refetched);
  });

  it("returns the same object when nothing changes — the cheap bail", () => {
    const alpha = seedJsonBuffer("alpha-id", ALPHA_ITEMS);
    expect(reconcileJsonBuffer(alpha, "alpha-id", ALPHA_ITEMS)).toBe(alpha);
    const edited = editJsonBuffer(alpha, "wip");
    expect(reconcileJsonBuffer(edited, "alpha-id", ALPHA_ITEMS)).toBe(edited);
  });
});
